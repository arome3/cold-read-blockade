// Playing a table on Sepolia from the browser: one SeatClient per seat (the player's and each bot's), reading
// public state and logs, holding only its own decrypted boats. Bots decide with the engine's policies.
import { ChainEvent, ChainSnapshot, type FairVerdict, POLICIES, judgeDealing, Rng, botView, decide, decideSide, hashSeed, probAtLeast, tableFromChain } from '@blockade/engine';
import { tellForBelief } from '../tells';
import C from './contracts.json';
import { type Address, type Hex, decodeEventLog, formatEther, parseEther } from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { type ChainWallet, ARENA, ARENA_ABI, FACTORY, FACTORY_ABI, LOBBY, LOBBY_ABI, TABLE_ABI, gasPrice, decrypt, encrypt8, publicClient, publicDecrypt, sendTx, sponsoredWallet } from './fhe';

export const PHASES = ['none', 'open', 'bidding', 'sides', 'awaiting', 'finished'] as const;
export type Phase = (typeof PHASES)[number];
const ZERO32 = ('0x' + '00'.repeat(32)) as Hex;
const NONE = 255;

export const DEFAULT_SETTINGS = {
  seats: 3, openingMin: 2, strikes: 2, maxRounds: 0, heatLimit: 3, coves: 2, reefs: 1, pingsPerSeat: 1,
  signalsPerSeat: 0, whispersPerSeat: 0, movement: true, crew: false, seizeOnLoss: true, sides: true, orders: true,
  verdictTimeout: 1800, sideWindow: 90, timeBank: 1800, timeIncrement: 30,
};
const NO_MODS = [0, 1, 2, 3].map(() => ({ freeExtraMove: false, pingEveryRound: false, extraPings: 0 }));

async function read<T = any>(t: Address, functionName: string, args: any[] = []): Promise<T> {
  return publicClient.readContract({ address: t, abi: TABLE_ABI, functionName, args } as any) as Promise<T>;
}

/** Contracts that open tables and have no code that presets them: the Lobby and the Ladder. */
export const DEALERS = [LOBBY, (C.sepolia.contracts as any).Ladder?.address].filter(Boolean) as Address[];

/** Is this table dealt by the chain alone? The creator of a player-made table may hand over its hidden hazards
 *  and orders (presetSecrets) until it starts, or give a seat a bonus (mods). Tables the Lobby or the Ladder
 *  opened can do neither. Read again before a table starts and after: only then is the answer final. */
export async function fairness(t: Address) {
  const isTable = (await publicClient.readContract({ address: FACTORY, abi: FACTORY_ABI, functionName: 'isTable', args: [t] } as any)) as boolean;
  if (!isTable) return { ...judgeDealing({ isTable, preset: false, modded: false, creator: '', open: false }, DEALERS), creator: '' as Address };
  const s: any = await read(t, 'settings');
  const [preset, creator, phase, infos] = await Promise.all([
    read<boolean>(t, 'presetDone'),
    read<Address>(t, 'creator'),
    read(t, 'phase'),
    Promise.all(Array.from({ length: Number(s.seats) }, (_, i) => read(t, 'seatInfo', [i]))),
  ]);
  const modded = (infos as any[]).some((x) => x.mods.freeExtraMove || x.mods.pingEveryRound || Number(x.mods.extraPings) > 0);
  return { ...judgeDealing({ isTable, preset, modded, creator, open: Number(phase) <= 1 }, DEALERS), creator };
}

export function assertFair(f: FairVerdict) {
  if (f.fair) return;
  throw new Error(
    f.reason === 'preset' ? 'This table\'s creator chose its hidden hazards and orders by hand. Cold Read only sits at tables the chain deals.'
    : f.reason === 'modded' ? 'This table gives one seat a bonus. Cold Read only sits at even tables.'
    : 'That address is not a table from the Cold Read factory.');
}

/** House bots the Arena currently trusts at this level (4 = attested house release), to seat on a Lobby table. */
export async function houseRoster(trustAtLeast = 4): Promise<Address[]> {
  const n = Number(await publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'rosterLength' } as any));
  const all = (await Promise.all(Array.from({ length: n }, (_, i) => publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'roster', args: [BigInt(i)] } as any)))) as Address[];
  if (!all.length) return [];
  const t = (await publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'trustOfMany', args: [all] } as any)) as number[];
  return all.filter((_, i) => Number(t[i]) >= trustAtLeast);
}

/** The names bots registered in the Arena under ("House The Fence"), and the persona each name points to. */
export async function arenaNames(players: Address[]): Promise<{ name: string; who?: string }[]> {
  return Promise.all(
    players.map(async (p) => {
      try {
        const [b] = (await publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'botOf', args: [p] } as any)) as any;
        const name = String(b?.name ?? '').replace(/^House\s+/i, '').trim();
        const who = ['colonel', 'fence', 'clerk', 'runner', 'captain'].find((k) => name.toLowerCase().includes(k));
        return { name, who };
      } catch {
        return { name: '' };
      }
    }),
  );
}

export type Move = { boat: number; d1: number; d2: number };

export class SeatClient {
  seat = -1;
  own = { cells: [0, 0, 0, 0], states: [0, 0, 0, 0], assignment: [0, 1, 2, 3] };
  pings: { target: number; lane: number; count: number }[] = [];
  fromBlock = 0n;
  constructor(readonly table: Address, readonly w: ChainWallet, readonly label: string) {}

  private tx(fn: string, args: any[]) {
    return sendTx(this.w, this.table, TABLE_ABI, fn, args);
  }

  async join(fleet: number[], traits: number[], cells: number[], assignment: number[], team = 0) {
    const e = await encrypt8(this.w, this.table, [...cells, ...assignment]);
    const rc = await this.tx('join', [team, fleet, traits, e.handles.slice(0, 8), e.proof]);
    this.fromBlock = rc.blockNumber - 5n;
    // read at the join's block: a load-balanced node may not have seen it yet
    for (let i = 0; i < 20; i++) {
      try {
        this.seat = Number(await publicClient.readContract({ address: this.table, abi: TABLE_ABI, functionName: 'seatOf', args: [this.w.address], blockNumber: rc.blockNumber } as any));
        if (this.seat !== NONE) break;
      } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    this.own = { cells: [...cells], states: [0, 0, 0, 0], assignment: [...assignment] };
  }

  /** Re-read this seat's own boats: one batched decryption. */
  async refreshOwn() {
    const info: any = await read(this.table, 'seatInfo', [this.seat]);
    const hs: Hex[] = [];
    const idx: number[] = [];
    for (let b = 0; b < 4; b++) {
      if (!info.alive[b]) continue;
      const h = (await read<Hex[]>(this.table, 'boatHandles', [this.seat, b])) as Hex[];
      hs.push(h[0], h[1]);
      idx.push(b);
    }
    const vals = await decrypt(this.w, this.table, hs);
    idx.forEach((b, i) => {
      this.own.cells[b] = vals[2 * i];
      this.own.states[b] = vals[2 * i + 1];
    });
  }

  /** A finished table's log, saved from Etherscan: the replay reads it instead of a (pruned) RPC. */
  staticLogs: { topics: Hex[]; data: Hex; tx?: string; time?: number }[] | null = null;

  async events(): Promise<ChainEvent[]> {
    const logs: any[] = this.staticLogs ?? (await publicClient.getLogs({ address: this.table, fromBlock: this.fromBlock > 0n ? this.fromBlock : 0n }));
    const out: ChainEvent[] = [];
    let lastCall: any;
    for (const l of logs) {
      let d: any;
      try {
        d = decodeEventLog({ abi: TABLE_ABI, data: l.data, topics: l.topics });
      } catch {
        continue;
      }
      const a = d.args;
      const n = (x: any) => Number(x);
      const before = out.length;
      switch (d.eventName) {
        case 'BidMade': out.push({ type: 'bid', round: n(a.round), seat: n(a.seat), q: n(a.q), lane: n(a.lane) }); break;
        case 'Called': lastCall = { type: 'call', round: n(a.round), seat: n(a.seat), q: n(a.q), lane: n(a.lane), bidder: n(a.bidder) }; out.push(lastCall); break;
        case 'Verdict': out.push({ type: 'verdict', round: n(a.round), pass: a.pass, caller: n(a.caller), bidder: n(a.bidder), loser: n(a.loser), q: lastCall?.q ?? 0, lane: lastCall?.lane ?? 0 }); break;
        case 'Surrendered': out.push({ type: 'surrender', round: n(a.round), seat: n(a.seat), boat: n(a.boat) }); break;
        case 'Out': out.push({ type: 'out', seat: n(a.seat), reason: n(a.reason) }); break;
        case 'Spotted': out.push({ type: 'spotted', round: n(a.round), seat: n(a.seat), boat: n(a.boat), row: n(a.row), col: n(a.col) }); break;
        case 'Pinged': out.push({ type: 'ping', round: n(a.round), seat: n(a.seat), target: n(a.target) }); break;
        case 'Moved': out.push({ type: 'moved', round: n(a.round), seat: n(a.seat), second: a.second }); break;
      }
      // keep where each event came from, so a replay can link it to its transaction
      if (out.length > before) Object.assign(out[out.length - 1], { tx: l.tx ?? l.transactionHash, time: l.time });
    }
    return out;
  }

  async snapshot(): Promise<ChainSnapshot & { swept: boolean; inSides: boolean[]; caller: number; sealed: boolean[]; salvage: number[]; settled: boolean[]; winnerTeam: number; joined: number; totalSeats: number; players: Address[] }> {
    const s: any = await read(this.table, 'settings');
    const n = Math.min(Number(s.seats), Number(await read(this.table, 'joined')) || 0);
    const [infos, hasBid, round, opener, toAct, phase, swept, inSides, caller, winnerTeam, events, joined] = await Promise.all([
      Promise.all(Array.from({ length: n }, (_, i) => read(this.table, 'seatInfo', [i]))),
      read<boolean>(this.table, 'hasBid'),
      read(this.table, 'round'),
      read(this.table, 'opener'),
      read(this.table, 'toAct'),
      read(this.table, 'phase'),
      read<boolean>(this.table, 'swept'),
      read<boolean[]>(this.table, 'sidesOf'),
      read(this.table, 'caller'),
      read(this.table, 'winnerTeam'),
      this.events(),
      read(this.table, 'joined'),
    ]);
    const seats = [];
    const sealed: boolean[] = [];
    const salvage: number[] = [];
    const settled: boolean[] = [];
    const players: Address[] = [];
    for (const x of infos as any[]) {
      players.push(x.player);
      sealed.push(x.sideSealed);
      salvage.push(Number(x.salvage));
      settled.push(x.settled);
      seats.push({
        team: Number(x.team), fleet: [...x.fleet].map(Number), traits: [...x.traits].map(Number), strikes: Number(x.strikes),
        out: x.out, pendingSurrender: x.pendingSurrender, alive: [...x.alive], pingsLeft: Number(x.pingsLeft),
        pingUsedThisRound: x.pingUsedThisRound, secondMoves: Number(x.secondMoves),
        mods: { freeExtraMove: x.mods.freeExtraMove, pingEveryRound: x.mods.pingEveryRound, extraPings: Number(x.mods.extraPings) },
      });
    }
    const b: any = hasBid ? await read(this.table, 'standing') : null;
    return {
      settings: { seats: n, openingMin: Number(s.openingMin), strikes: Number(s.strikes), heatLimit: Number(s.heatLimit), movement: s.movement, crew: s.crew, sides: s.sides, orders: s.orders, pingsPerSeat: Number(s.pingsPerSeat) },
      round: Number(round),
      opener: Number(opener),
      toAct: Number(toAct),
      phase: PHASES[Number(phase)] as any,
      bid: b ? { q: Number(b[0] ?? b.q), lane: Number(b[1] ?? b.lane), seat: Number(b[2] ?? b.seat) } : null,
      seats,
      events,
      own: { seat: this.seat, ...this.own, pings: this.pings },
      seed: hashSeed(this.table),
      swept: swept as boolean,
      inSides: [...(inSides as boolean[])],
      caller: Number(caller),
      sealed,
      salvage,
      settled,
      winnerTeam: Number(winnerTeam),
      joined: Number(joined),
      totalSeats: Number(s.seats),
      players,
    };
  }

  // ------------------------------------------------------------ actions

  private async moveArgs(m?: Move) {
    const v = m ? [m.boat, m.d1, m.d2] : [4, 0, 0];
    const e = await encrypt8(this.w, this.table, v);
    return { h: e.handles.slice(0, 3), proof: e.proof };
  }

  private async first(moves: Move[], surrender: number) {
    if (moves.length < 2) return;
    const m = await this.moveArgs(moves[0]);
    await this.tx('moveFirst', [surrender, m.h, m.proof]);
  }

  async bid(q: number, lane: number, moves: Move[], surrender = NONE) {
    const opening = !(await read<boolean>(this.table, 'hasBid'));
    if (opening) {
      await this.tx('bid', [q, lane, surrender, [ZERO32, ZERO32, ZERO32], '0x']);
    } else {
      await this.first(moves, surrender);
      const m = await this.moveArgs(moves[moves.length - 1]);
      await this.tx('bid', [q, lane, surrender, m.h, m.proof]);
    }
    if (moves.length && !opening) await this.refreshOwn();
  }

  async call(moves: Move[], surrender = NONE) {
    await this.first(moves, surrender);
    const m = await this.moveArgs(moves[moves.length - 1]);
    await this.tx('challenge', [surrender, m.h, m.proof]);
    await this.tx('sweep', []);
    if (moves.length) await this.refreshOwn();
  }

  async ping(target: number, lane: number) {
    const e = await encrypt8(this.w, this.table, [lane]);
    await this.tx('ping', [target, e.handles[0], e.proof]);
    const h: any = await read(this.table, 'seatHandles', [this.seat]);
    const [count] = await decrypt(this.w, this.table, [h[4] ?? h.pingAnswer]);
    this.pings.push({ target, lane, count });
    return count;
  }

  async sealSide(side: number) {
    const e = await encrypt8(this.w, this.table, [side]);
    await this.tx('sealSide', [e.handles[0], e.proof]);
  }

  async relayVerdict() {
    const handles = (await read<Hex[]>(this.table, 'publishedHandles')) as Hex[];
    const pub = await publicDecrypt(this.w, [...handles]);
    await this.tx('finalize', [pub.abiEncodedClearValues, pub.decryptionProof]);
    return Boolean(pub.clearValues[handles[0]]);
  }

  async settle() {
    const rc = await this.tx('settle', [this.seat]);
    const ev = rc.logs.map((l: any) => { try { return decodeEventLog({ abi: TABLE_ABI, data: l.data, topics: l.topics }); } catch { return null; } }).find((e: any) => e?.eventName === 'SettleRequested') as any;
    const pub = await publicDecrypt(this.w, [ev.args.doneHandle, ev.args.findsHandle]);
    await this.tx('recordSettle', [this.seat, pub.abiEncodedClearValues, pub.decryptionProof]);
    return { done: Boolean(pub.clearValues[ev.args.doneHandle]), finds: Number(pub.clearValues[ev.args.findsHandle]) };
  }
}

/** A bot seat run in this browser. It sees only its own seat, like any player; the player could peek at its
 *  keys, so tables with local bots are practice, not ranked. */
export interface ChainTell { seat: number; round: number; q: number; lane: number; text: string; nervous: boolean; bluff: boolean }

export class LocalBot extends SeatClient {
  rng: Rng;
  /** Called with the bot's tell just before its bid goes out, so the table can watch it while the bid is sealed. */
  onTell?: (t: ChainTell) => void;
  constructor(table: Address, w: ChainWallet, readonly policy: string) {
    super(table, w, POLICIES[policy]?.name ?? policy);
    this.rng = new Rng(hashSeed(w.address));
  }

  async joinRandom(fleet: number[]) {
    const cells = [0, 1, 2, 3].map(() => this.rng.int(16));
    await this.join(fleet, [0, 0, 0, 0], cells, this.rng.shuffle([0, 1, 2, 3]));
  }

  /** Do this seat's part now, if any. Returns a line for the log when it acted. */
  async step(snap: Awaited<ReturnType<SeatClient['snapshot']>>): Promise<string | null> {
    const pol = POLICIES[this.policy];
    // an answer from a node behind the chain: act only on the newest table this bot has seen
    if (snap.events.length < this.seenEvents) return null;
    this.seenEvents = snap.events.length;
    if (snap.phase === 'bidding' && snap.toAct === this.seat) {
      // a node behind the chain can still show the turn this bot just played: never act twice on one state
      const key = `${snap.round}-${snap.bid?.q ?? ''}-${snap.bid?.lane ?? ''}`;
      if (snap.bid?.seat === this.seat || key === this.actedKey) return null;
      this.actedKey = key;
      try {
        return await this.playTurn(snap, pol);
      } catch (e) {
        this.actedKey = '';
        throw e;
      }
    }
    if (snap.phase === 'sides' && snap.inSides[this.seat] && !snap.sealed[this.seat]) {
      await this.sealSide(decideSide(tableFromChain(snap), this.seat, pol));
      return `${this.label} seals a side`;
    }
    if (snap.phase === 'awaiting' && snap.caller === this.seat) {
      const pass = await this.relayVerdict();
      return `The patrol: ${pass ? 'PASS' : 'SEIZED'}`;
    }
    return this.afterStep(snap);
  }

  private actedKey = '';
  private seenEvents = -1;

  private async playTurn(snap: Awaited<ReturnType<SeatClient['snapshot']>>, pol: any): Promise<string> {
    {
      let acts = decide(tableFromChain(snap), this.seat, { policy: pol });
      if (acts[0]?.type === 'ping') {
        const p: any = acts[0];
        await this.ping(p.target, p.lane);
        acts = decide(tableFromChain(await this.snapshot()), this.seat, { policy: { ...pol, pingWhenUnsure: false } });
      }
      const a: any = acts.find((x: any) => x.type === 'bid' || x.type === 'call');
      const moves = (a.moves ?? []).slice(0, 2).map((m: any) => ({ boat: m.boat, d1: m.dirs[0] ?? 0, d2: m.dirs[1] ?? 0 }));
      if (a.type === 'bid') {
        const t = tableFromChain(snap);
        const view = botView(t, this.seat);
        const p = probAtLeast(view, a.q, a.lane, new Map(view.rivals.map((r) => [r.seat, Array(8).fill(0.25)])));
        const tell = tellForBelief(this.policy, p, `${this.table}:${this.seat}:${snap.events.length}`);
        this.onTell?.({ seat: this.seat, round: snap.round, q: a.q, lane: a.lane, ...tell });
        await this.bid(a.q, a.lane, moves, a.surrender ?? NONE);
        return `${this.label} bids ${a.q} in ${'ABCD1234'[a.lane]}`;
      }
      await this.call(moves, a.surrender ?? NONE);
      return `${this.label} calls`;
    }
  }

  private async afterStep(snap: Awaited<ReturnType<SeatClient['snapshot']>>): Promise<string | null> {
    if (snap.phase === 'finished' && !snap.settled[this.seat]) {
      const r = await this.settle();
      return `${this.label} settles: order ${r.done ? 'done' : 'not done'}, ${r.finds} finds`;
    }
    return null;
  }
}

const BOT_KEYS = 'blockade.botKeys';
export function botKeys(n: number): Hex[] {
  let keys: Hex[] = [];
  try {
    keys = JSON.parse(localStorage.getItem(BOT_KEYS) ?? '[]');
  } catch {}
  while (keys.length < n) keys.push(generatePrivateKey());
  try {
    localStorage.setItem(BOT_KEYS, JSON.stringify(keys));
  } catch {}
  return keys.slice(0, n);
}

/** Opens a table: you in seat 0, bots after you. Funds the bot wallets from yours if they are low. */
export async function openTable(player: ChainWallet, botPolicies: string[], log: (m: string) => void, settings = DEFAULT_SETTINGS, seats = botPolicies.length + 1, guests: Address[] = []) {
  const s = { ...settings, seats };
  const wallets = await Promise.all(botKeys(botPolicies.length).map((k) => sponsoredWallet(k)));
  // When every seat is known (you, your browser bots, the house), the Lobby opens the table: it has no code that
  // presets hazards, so the deal is the chain's by contract. A table left open for friends is opened by you.
  const known = botPolicies.length + 1 + guests.length >= seats;
  let table: Address;
  if (known) {
    const players = [player.address, ...wallets.map((w) => w.address), ...guests];
    const rc = await sendTx(player, LOBBY, LOBBY_ABI, 'openInvite', [s, players, 0n]);
    const ev = rc.logs.map((l: any) => { try { return decodeEventLog({ abi: LOBBY_ABI, data: l.data, topics: l.topics }); } catch { return null; } }).find((e: any) => e?.eventName === 'GameOpened') as any;
    table = ev.args.table as Address;
    log(`The Lobby contract opened table ${table}`);
  } else {
    const rc = await sendTx(player, FACTORY, FACTORY_ABI, 'createTable', [s, NO_MODS]);
    const ev = rc.logs.map((l: any) => { try { return decodeEventLog({ abi: FACTORY_ABI, data: l.data, topics: l.topics }); } catch { return null; } }).find((e: any) => e?.eventName === 'TableCreated') as any;
    table = ev.args.table as Address;
    log(`Table opened at ${table}`);
  }
  const bots: LocalBot[] = [];
  for (const [i, w] of wallets.entries()) bots.push(new LocalBot(table, w, botPolicies[i]));
  const need = parseEther('0.00004');
  for (const b of bots) {
    if (b.w.sponsored) continue; // gas is paid by the paymaster
    const bal = await publicClient.getBalance({ address: b.w.address });
    if (bal < need) {
      const hash = await player.wallet.sendTransaction({ account: player.wallet.account ?? (player.address as any), chain: undefined, to: b.w.address, value: need - bal, gasPrice: await gasPrice() } as any);
      await publicClient.waitForTransactionReceipt({ hash });
      log(`Sent ${formatEther(need - bal)} ETH of gas money to ${b.label}`);
    }
  }
  return { table, bots };
}

const PLAYER_KEY = 'blockade.playerKey';
/** The player's own key, made on first play and kept in this browser. With a paymaster it never needs ETH. */
export function playerKey(): Hex {
  try {
    const k = localStorage.getItem(PLAYER_KEY) as Hex | null;
    if (k) return k;
  } catch {}
  const k = generatePrivateKey();
  try {
    localStorage.setItem(PLAYER_KEY, k);
  } catch {}
  return k;
}

/** Open a ranked table through the Ladder (the standard rules; no bots from this browser). */
export async function openRanked(player: ChainWallet, seats: number, log: (m: string) => void) {
  const { LADDER, LADDER_ABI } = await import('./ladder');
  if (!LADDER) throw new Error('no Ladder deployed');
  const rc = await sendTx(player, LADDER, LADDER_ABI, 'openRanked', [seats]);
  const ev = rc.logs.map((l: any) => { try { return decodeEventLog({ abi: LADDER_ABI, data: l.data, topics: l.topics }); } catch { return null; } }).find((e: any) => e?.eventName === 'RankedOpened') as any;
  log(`Ranked table opened at ${ev.args.table}`);
  return ev.args.table as Address;
}

/** Attach to a table someone else opened (a friend's link), as a new player. */
export async function attachTable(table: Address, w: ChainWallet) {
  assertFair(await fairness(table));
  const c = new SeatClient(table, w, 'You');
  c.fromBlock = (await publicClient.getBlockNumber()) - 40_000n;
  const seat = Number(await read(table, 'seatOf', [w.address]));
  if (seat !== NONE) c.seat = seat;
  return c;
}

/** Quick match through the Lobby: queue, then wait until a table holding this player opens. */
export async function quickMatch(w: ChainWallet, seats: number, log: (m: string) => void): Promise<Address> {
  const { LOBBY, LOBBY_ABI } = await import('./fhe');
  const from = await publicClient.getBlockNumber();
  await sendTx(w, LOBBY, LOBBY_ABI, 'queue', [seats]);
  log(`Waiting for ${seats - 1} more player(s)…`);
  for (;;) {
    const logs = await publicClient.getLogs({ address: LOBBY, fromBlock: from - 5n });
    for (const l of logs) {
      try {
        const d: any = decodeEventLog({ abi: LOBBY_ABI, data: l.data, topics: l.topics });
        if (d.eventName === 'Matched' && (d.args.players as string[]).some((p) => p.toLowerCase() === w.address.toLowerCase())) return d.args.table as Address;
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
}
