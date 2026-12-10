// @blockade/ladder: the published rules for turning finished ranked tables into ratings. The daily rater runs
// this and publishes the file in the Ladder contract's calldata; anyone can run it again over the same blocks and
// compare hashes. It reads only public chain data, so it needs no wallet.
import { ordinal, rate, rating } from 'openskill';
import { type Address, type Hex, type PublicClient, decodeEventLog, decodeFunctionData, hexToString, keccak256, toHex } from 'viem';

export const LADDER_RULES = 'cold-read-blockade ladder v1: OpenSkill Plackett-Luce (mu 25, sigma 25/3); one game per finished ranked table, ' +
  'ordered by end block then table address; place 1 for the winning seat, then by final salvage (from Settled events) (ties share a place); a table counts only if ' +
  'every seat has settled by the cutoff and every seat is a player with no Arena label or a House bot (attested, unexpired, release active) at the block it ended; score = mu - 3 sigma';


export interface LadderPlayer {
  address: Address;
  mu: number;
  sigma: number;
  score: number;
  games: number;
  wins: number;
  house?: string; // the house bot's name, when it is one
}
export interface LadderGame {
  table: Address;
  endedAt: number;
  places: { player: Address; place: number; salvage: number }[];
}
export interface LadderFile {
  version: 1;
  rules: string;
  day: number;
  cutoffBlock: number;
  games: LadderGame[];
  skipped: { table: Address; why: string }[];
  players: LadderPlayer[];
}

const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** Public RPCs drop wide log queries now and then: retry, then split the range. */
async function getLogsRetry(pc: PublicClient, address: Address, a: bigint, b: bigint, depth = 0): Promise<any[]> {
  for (let i = 0; i < 3; i++) {
    try {
      return await pc.getLogs({ address, fromBlock: a, toBlock: b });
    } catch (e) {
      if (i === 2 && (depth > 3 || b - a < 500n)) throw e;
      await new Promise((r) => setTimeout(r, 400 * (i + 1)));
    }
  }
  const m = (a + b) / 2n;
  return [...(await getLogsRetry(pc, address, a, m, depth + 1)), ...(await getLogsRetry(pc, address, m + 1n, b, depth + 1))];
}

async function logs(pc: PublicClient, address: Address, abi: any[], from: bigint, to: bigint) {
  const out: { name: string; args: any; block: bigint; tx: Hex }[] = [];
  for (let a = from; a <= to; a += 10_000n) {
    const b = a + 9_999n < to ? a + 9_999n : to;
    for (const l of await getLogsRetry(pc, address, a, b)) {
      try {
        const d: any = decodeEventLog({ abi, data: l.data, topics: l.topics });
        out.push({ name: d.eventName, args: d.args, block: l.blockNumber!, tx: l.transactionHash! });
      } catch {}
    }
  }
  return out;
}

/** Where the contracts are and what they look like. */
export interface LadderPlaces {
  ladder: Address;
  arena: Address;
  ladderBlock: bigint;
  arenaBlock: bigint;
  abi: { ladder: any[]; arena: any[]; table: any[] };
}

/** Compute the ladder over every ranked table that ended at or before `cutoffBlock`. */
export async function computeLadder(pc: PublicClient, day: number, cutoffBlock: bigint, at: LadderPlaces): Promise<LadderFile> {
  if (!at.ladder) throw new Error('no Ladder deployed');
  const { ladder: LADDER_ABI, arena: ARENA_ABI, table: TABLE_ABI } = at.abi;
  const opened = (await logs(pc, at.ladder, LADDER_ABI, at.ladderBlock, cutoffBlock)).filter((e) => e.name === 'RankedOpened');
  const arena = await logs(pc, at.arena, ARENA_ABI, at.arenaBlock, cutoffBlock);
  const ttl = 7 * 24 * 3600; // the Arena's attestation lifetime
  const times = new Map<bigint, number>();
  const time = async (b: bigint) => {
    if (!times.has(b)) times.set(b, Number((await pc.getBlock({ blockNumber: b })).timestamp));
    return times.get(b)!;
  };
  /** The Arena's view of an address at a block, from its event history: null for a player with no label. */
  const label = async (who: Address, at: bigint): Promise<{ ok: boolean; name?: string } | null> => {
    const reg = arena.filter((e) => e.name === 'Registered' && e.block <= at && (e.args.bot as string).toLowerCase() === who.toLowerCase()).at(-1);
    if (!reg) return null;
    if (Number(reg.args.trust) < 3) return { ok: false };
    if ((await time(at)) > (await time(reg.block)) + ttl) return { ok: false };
    const rel = arena.filter((e) => e.name === 'ReleaseSet' && e.block <= at && e.args.measurement === reg.args.measurement).at(-1);
    return { ok: !!rel?.args.active && rel.args.policy === reg.args.policy, name: reg.args.name };
  };

  const games: LadderGame[] = [];
  const skipped: LadderFile['skipped'] = [];
  const house = new Map<string, string>();
  for (const o of opened) {
    const table = o.args.table as Address;
    // only what the logs say up to the cutoff, plus fields fixed at join, so the result never changes later
    const ev = await logs(pc, table, TABLE_ABI, o.block, cutoffBlock);
    const ended = ev.find((e) => e.name === 'Ended');
    if (!ended) continue;
    const n = Number(o.args.seats);
    const settled = new Map<number, number>();
    for (const e of ev) if (e.name === 'Settled') settled.set(Number(e.args.seat), Number(e.args.salvage));
    if (settled.size < n) {
      skipped.push({ table, why: 'not every seat had settled' });
      continue;
    }
    const seats = await Promise.all(Array.from({ length: n }, (_, i) => pc.readContract({ address: table, abi: TABLE_ABI, functionName: 'seatInfo', args: [i] } as any) as Promise<any>));
    let why = '';
    for (const s of seats) {
      const l = await label(s.player, ended.block);
      if (l && !l.ok) why = `seat ${s.player} was a bot without a current House label`;
      if (l?.ok && l.name) house.set(s.player.toLowerCase(), l.name);
    }
    if (why) {
      skipped.push({ table, why });
      continue;
    }
    const winnerTeam = Number(ended.args.winnerTeam);
    const order = seats.map((s, i) => ({ player: s.player as Address, salvage: settled.get(i)!, won: Number(s.team) === winnerTeam, i }));
    order.sort((a, b) => Number(b.won) - Number(a.won) || b.salvage - a.salvage || a.i - b.i);
    const places = order.map((s, k) => {
      let place = k + 1;
      for (let j = k - 1; j >= 0 && order[j].won === s.won && order[j].salvage === s.salvage; j--) place = j + 1;
      return { player: s.player, place, salvage: s.salvage };
    });
    games.push({ table, endedAt: Number(ended.block), places });
  }
  games.sort((a, b) => a.endedAt - b.endedAt || a.table.toLowerCase().localeCompare(b.table.toLowerCase()));

  const book = new Map<string, { r: ReturnType<typeof rating>; games: number; wins: number; address: Address }>();
  for (const g of games) {
    const ps = g.places.map((p) => {
      const k = p.player.toLowerCase();
      if (!book.has(k)) book.set(k, { r: rating(), games: 0, wins: 0, address: p.player });
      return book.get(k)!;
    });
    const out = rate(ps.map((p) => [p.r]), { rank: g.places.map((p) => p.place) });
    ps.forEach((p, i) => {
      p.r = out[i][0];
      p.games++;
      if (g.places[i].place === 1) p.wins++;
    });
  }
  const players: LadderPlayer[] = [...book.entries()]
    .map(([k, p]) => ({ address: p.address, mu: r6(p.r.mu), sigma: r6(p.r.sigma), score: r6(ordinal(p.r)), games: p.games, wins: p.wins, ...(house.has(k) ? { house: house.get(k) } : {}) }))
    .sort((a, b) => b.score - a.score || a.address.toLowerCase().localeCompare(b.address.toLowerCase()));
  return { version: 1, rules: LADDER_RULES, day, cutoffBlock: Number(cutoffBlock), games, skipped, players };
}

/** The exact bytes that are published and hashed. */
export function encodeLadder(f: LadderFile): Hex {
  return toHex(JSON.stringify(f));
}

/** The latest published ladder, read back from the publishing transaction's calldata and checked against the
 *  hash the contract stored. */
export async function latestLadder(pc: PublicClient, at: LadderPlaces) {
  if (!at.ladder) return null;
  const top = await pc.getBlockNumber({ cacheTime: 0 });
  const LADDER_ABI = at.abi.ladder;
  // the latest day and its cutoff are in storage; the publish follows the cutoff within a few blocks
  const day = Number(await pc.readContract({ address: at.ladder, abi: LADDER_ABI, functionName: 'latestDay' }));
  if (!day) return null;
  const d: any = await pc.readContract({ address: at.ladder, abi: LADDER_ABI, functionName: 'dayOf', args: [day] });
  const cutoff = BigInt(d[1]);
  const near = (await logs(pc, at.ladder, LADDER_ABI, cutoff, top < cutoff + 5000n ? top : cutoff + 5000n)).filter((e) => e.name === 'RatingsPublished');
  const pub = near.at(-1) ?? (await logs(pc, at.ladder, LADDER_ABI, at.ladderBlock, top)).filter((e) => e.name === 'RatingsPublished').at(-1);
  if (!pub) return null;
  const tx = await pc.getTransaction({ hash: pub.tx });
  const { args } = decodeFunctionData({ abi: LADDER_ABI, data: tx.input }) as any;
  const bytes = args[2] as Hex;
  const file = JSON.parse(hexToString(bytes)) as LadderFile;
  return { file, root: pub.args.root as Hex, matches: keccak256(bytes) === pub.args.root, tx: pub.tx, block: pub.block };
}

export const utcDay = (ms = Date.now()) => Math.floor(ms / 86_400_000);
