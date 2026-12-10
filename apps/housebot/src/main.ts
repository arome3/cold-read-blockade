// House bots. Inside a Phala Cloud TDX machine this process:
//  1. derives one key per seat from the machine's key service (no one outside the machine ever holds them),
//  2. proves each key on chain: a TDX quote binding (key address, policy hash) goes to the Arena, which has it
//     verified by Automata's DCAP verifier against Intel's collateral, and labels the bot Attested or House,
//  3. watches the Arena for tables that summon house bots, joins them, and plays them out with the same engine
//     policies the browser bots use, seeing only its own encrypted boats, like any player.
// Gas is paid by the paymaster (EIP-7702), so the keys never need ETH. Outside a TDX machine (no dstack socket)
// it runs with keys from HOUSE_KEYS and registers as Committed instead, for local testing.
import fs from 'node:fs';
import http from 'node:http';
import { POLICIES } from '@blockade/engine';
import { type Address, type Hex, concat, decodeEventLog, encodeAbiParameters, keccak256, pad, toHex } from 'viem';
import { ARENA, ARENA_ABI, type ChainWallet, TABLE_ABI, localWallet, publicClient, sendTx, sponsoredWallet } from '../../prototype/src/chain/fhe';
import { LocalBot, fairness } from '../../prototype/src/chain/game';
import { LADDER, LADDER_ABI, computeLadder, encodeLadder, utcDay } from '../../prototype/src/chain/ladder';
import { deriveKey, quote, socket } from './dstack';

const SEATS = Number(process.env.HOUSE_SEATS ?? 3);
const STYLES = (process.env.HOUSE_POLICIES ?? 'colonel,fence,clerk,runner').split(',');
const FLEET = [0, 0, 2, 3];
const POLL_MS = 5000;
const TABLE_LIMIT_MS = 4 * 3600_000;
const RENEW_BEFORE_S = 2 * 24 * 3600;
/** The policy hash: this very file, which holds the engine and its policies. The compose file that launches the
 *  machine carries the same bytes, so the release measurement covers them too. */
const POLICY_HASH = keccak256(fs.readFileSync(process.argv[1]));

type Seat = { i: number; w: ChainWallet; plain: ChainWallet; style: string; name: string; table?: Address; trust: number };
const seats: Seat[] = [];
const tables = new Map<Address, { since: number; bots: LocalBot[]; log: string[]; done?: boolean }>();
const log = (m: string) => console.log(`${new Date().toISOString()} ${m}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function keys(): Promise<Hex[]> {
  if (socket) return Promise.all(Array.from({ length: SEATS }, (_, i) => deriveKey(`blockade/house/${i}`)));
  const ks = (process.env.HOUSE_KEYS ?? '').split(',').filter(Boolean) as Hex[];
  if (ks.length < SEATS) throw new Error(`no dstack socket: set HOUSE_KEYS to ${SEATS} private keys`);
  return ks.slice(0, SEATS);
}

async function trustOf(a: Address) {
  const [bot, now] = (await publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'botOf', args: [a] })) as any;
  return { trust: Number(now), expires: Number(bot.expires), policy: bot.policy as Hex };
}

/** Attest (or re-attest) a seat when its label is missing, stale, or for other code. */
async function attest(s: Seat) {
  const t = await trustOf(s.w.address);
  const now = Math.floor(Date.now() / 1000);
  const fresh = t.policy === POLICY_HASH && (socket ? t.trust >= 3 && t.expires - now > RENEW_BEFORE_S : t.trust === 2);
  if (fresh) {
    s.trust = t.trust;
    return;
  }
  if (socket) {
    // verifying a quote costs about 6.5M gas, more than the paymaster takes in one user operation; at Sepolia's
    // prices it is a few millionths of an ETH, paid from the seat's own balance
    // the quote is anchored to a recent block, so it can never be replayed later (the Arena takes the last 256)
    const anchor = (await publicClient.getBlockNumber({ cacheTime: 0 })) - 2n;
    const { hash } = await publicClient.getBlock({ blockNumber: anchor });
    const bind = keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'bytes32' }, { type: 'bytes32' }], [s.w.address, POLICY_HASH, hash!]));
    const q = await quote(concat([bind, pad(toHex(anchor), { size: 32 })]));
    const bal = await publicClient.getBalance({ address: s.w.address });
    if (bal < 10_000_000_000_000n) throw new Error(`${s.w.address} needs a little Sepolia ETH to attest (has ${bal} wei)`);
    await sendTx(s.plain, ARENA, ARENA_ABI, 'registerAttested', [q.quote, s.name, POLICY_HASH, anchor]);
  } else {
    await sendTx(s.w, ARENA, ARENA_ABI, 'registerCommitted', [s.name, POLICY_HASH]);
  }
  // the receipt came from the bundler; a load-balanced node may not have the block yet
  for (let i = 0; i < 10 && !(s.trust = (await trustOf(s.w.address)).trust); i++) await sleep(3000);
  log(`${s.name} ${s.w.address} registered: trust ${['none', 'open', 'committed', 'attested', 'house'][s.trust]}`);
}

/** Seat idle house bots at a summoned table. A seat already taken by one of ours (from before a restart) is
 *  picked up again: its boats came from a generator seeded by its address, so they can be re-derived, and their
 *  current state is decrypted from the table. */
async function answer(table: Address, count: number, trustAtLeast: number) {
  const existing = tables.get(table);
  if (existing?.done) return;
  const probe = new LocalBot(table, seats[0].w, 'clerk');
  probe.fromBlock = (await publicClient.getBlockNumber()) - 5000n;
  const snap = await probe.snapshot();
  if (snap.phase === 'finished' || snap.phase === 'none') return;
  // never lend a house seat to a table whose creator chose the hidden hazards or gave a seat a bonus
  const fair = await fairness(table);
  if (!fair.fair) return log(`refused ${table}: ${fair.reason}`);
  const seated = seats.filter((s) => snap.players.some((p) => p.toLowerCase() === s.w.address.toLowerCase()));
  // a second summon to a table we already play only adds seats
  const mine = existing ? [] : seated;
  // labels change outside this process (a release listed or withdrawn), so read them fresh
  const now = (await publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'trustOfMany', args: [seats.map((s) => s.w.address)] })) as number[];
  seats.forEach((s, i) => (s.trust = Number(now[i])));
  const free = snap.phase === 'open' ? snap.totalSeats - snap.joined : 0;
  const idle = seats.filter((s) => !s.table && !seated.includes(s) && s.trust >= trustAtLeast);
  const take = idle.slice(0, Math.max(0, Math.min(count - mine.length, free)));
  if (!take.length && !mine.length) return log(`summoned to ${table} but no idle seat with trust >= ${trustAtLeast}`);
  const entry = existing ?? { since: Date.now(), bots: [] as LocalBot[], log: [] as string[] };
  tables.set(table, entry);
  const bot = (s: Seat) => {
    s.table = table;
    const b = new LocalBot(table, s.w, s.style);
    (b as any).label = s.name;
    b.fromBlock = probe.fromBlock;
    return b;
  };
  for (const s of mine) {
    const b = bot(s);
    b.own = { cells: [0, 1, 2, 3].map(() => b.rng.int(16)), states: [0, 0, 0, 0], assignment: b.rng.shuffle([0, 1, 2, 3]) };
    b.seat = snap.players.findIndex((p) => p.toLowerCase() === s.w.address.toLowerCase());
    await b.refreshOwn().catch(() => {});
    entry.bots.push(b);
    log(`${s.name} is back at seat ${b.seat + 1} of ${table}`);
  }
  for (const s of take) {
    const b = bot(s);
    for (let tries = 0; ; tries++) {
      try {
        await b.joinRandom(FLEET);
        entry.bots.push(b);
        log(`${s.name} took seat ${b.seat + 1} at ${table}`);
        break;
      } catch (e: any) {
        // the relayer or a node can fail for a moment; a seat that cannot join is let go
        log(`${s.name} join ${table}: ${String(e?.shortMessage ?? e?.message).slice(0, 160)}`);
        if (tries >= 4) {
          s.table = undefined;
          break;
        }
        await sleep(10_000);
      }
    }
  }
  if (!entry.bots.length) {
    tables.delete(table);
    throw new Error('no seat could join');
  }
  if (existing) return;
  play(table).catch((e) => log(`table ${table} stopped: ${e?.message ?? e}`));
}

async function play(table: Address) {
  const t = tables.get(table)!;
  const free = () => {
    for (const s of seats) if (s.table === table) s.table = undefined;
    t.done = true;
  };
  try {
    while (Date.now() - t.since < TABLE_LIMIT_MS) {
      try {
        const s = await t.bots[0].snapshot();
        // the last seat to join starts the table
        if (s.phase === 'open' && s.joined === s.totalSeats && t.bots.some((b) => b.seat === s.totalSeats - 1)) {
          // check again: a player-made table could have been preset while its seats filled
          const f = await fairness(table);
          if (!f.fair) {
            t.log.push(`refused to start: ${f.reason}`);
            free();
            return;
          }
          await sendTx(t.bots[0].w, table, TABLE_ABI, 'start', []);
          t.log.push('started');
          continue;
        }
        for (const b of t.bots) {
          const line = await b.step(s);
          if (line) {
            t.log.push(line);
            log(`${table.slice(0, 10)} ${line}`);
            break;
          }
        }
        if (s.phase === 'finished' && t.bots.every((b) => s.settled[b.seat])) {
          log(`${table.slice(0, 10)} finished: winner team ${s.winnerTeam}`);
          return;
        }
      } catch (e: any) {
        log(`${table.slice(0, 10)} ${String(e?.shortMessage ?? e?.message ?? e).slice(0, 200)}`);
      }
      await sleep(POLL_MS);
    }
  } finally {
    free();
  }
}

async function watch() {
  let from = (await publicClient.getBlockNumber()) - 300n;
  const retry: [Address, number, number, number][] = [];
  for (;;) {
    // summons that failed for a passing reason (a lagging node) are tried again for a few minutes
    for (const [table, count, trust, until] of retry.splice(0)) {
      if (Date.now() > until) continue;
      await answer(table, count, trust).catch(() => retry.push([table, count, trust, until]));
    }
    try {
      const top = await publicClient.getBlockNumber();
      if (top >= from) {
        const logs = await publicClient.getLogs({ address: ARENA, fromBlock: from, toBlock: top });
        for (const l of logs) {
          try {
            const d: any = decodeEventLog({ abi: ARENA_ABI, data: l.data, topics: l.topics });
            if (d.eventName === 'Summoned') {
              const args: [Address, number, number] = [d.args.table, Number(d.args.count), Number(d.args.trustAtLeast)];
              await answer(...args).catch((e) => {
                log(`summon ${args[0]}: ${String(e?.shortMessage ?? e?.message).slice(0, 160)}; will retry`);
                retry.push([...args, Date.now() + 5 * 60_000]);
              });
            }
          } catch (e: any) {
            if (!/not found on ABI|could not be found|Data size/i.test(String(e?.message))) log(`summon: ${String(e?.shortMessage ?? e?.message).slice(0, 200)}`);
          }
        }
        from = top + 1n;
      }
    } catch (e: any) {
      // a lagging node rejects a range past its head; the same range is asked again next time
      if (!/Invalid parameters/i.test(String(e?.message))) log(`watch: ${String(e?.shortMessage ?? e?.message).slice(0, 200)}`);
    }
    await sleep(POLL_MS);
  }
}

/** Once a day, the first house seat publishes the ladder (it is a rater in the Ladder contract). Running it here
 *  means the ratings come from the attested code; anyone can still recompute them from the chain. */
async function rateDaily() {
  if (!LADDER || process.env.LADDER_RATER !== '1') return;
  const today = utcDay();
  const latest = Number(await publicClient.readContract({ address: LADDER, abi: LADDER_ABI, functionName: 'latestDay' }));
  if (latest >= today) return;
  const cutoff = (await publicClient.getBlockNumber({ cacheTime: 0 })) - 30n; // nodes that trail the head miss recent logs
  const f = await computeLadder(publicClient as any, today, cutoff);
  await sendTx(seats[0].plain, LADDER, LADDER_ABI, 'publish', [today, cutoff, encodeLadder(f)]);
  log(`ladder for day ${today}: ${f.games.length} games, ${f.players.length} players, published`);
}

/** A small status page: who the house bots are and what they are playing. */
function serve() {
  http
    .createServer((_, res) => {
      res.setHeader('content-type', 'application/json');
      res.setHeader('access-control-allow-origin', '*');
      res.end(
        JSON.stringify({
          tee: !!socket,
          policyHash: POLICY_HASH,
          seats: seats.map((s) => ({ name: s.name, address: s.w.address, trust: s.trust, table: s.table ?? null })),
          tables: [...tables.entries()].slice(-20).map(([a, t]) => ({ table: a, since: new Date(t.since).toISOString(), done: !!t.done, log: t.log.slice(-12) })),
        }),
      );
    })
    .listen(Number(process.env.PORT ?? 8080));
}

async function main() {
  log(`house bots: ${SEATS} seats, policy ${POLICY_HASH}, ${socket ? `TDX via ${socket}` : 'no TEE (committed only)'}`);
  const ks = await keys();
  for (const [i, k] of ks.entries()) {
    const style = STYLES[i % STYLES.length];
    seats.push({ i, w: await sponsoredWallet(k), plain: localWallet(k), style, name: `House ${POLICIES[style]?.name ?? style}`, trust: 0 });
  }
  serve();
  for (const s of seats) log(`seat ${s.i}: ${s.name} ${s.w.address}`);
  for (const s of seats) {
    for (let tries = 0; ; tries++) {
      try {
        await attest(s);
        break;
      } catch (e: any) {
        log(`attest ${s.name}: ${String(e?.shortMessage ?? e?.message).slice(0, 300)}`);
        if (tries > 40) break;
        await sleep(30_000);
      }
    }
  }
  setInterval(() => seats.forEach((s) => attest(s).catch((e) => log(`renew ${s.name}: ${e?.message}`))), 6 * 3600_000);
  const rater = () => rateDaily().catch((e) => log(`ladder: ${String(e?.shortMessage ?? e?.message).slice(0, 200)}`));
  rater();
  setInterval(rater, 30 * 60_000);
  await watch();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
