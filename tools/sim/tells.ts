// Do tells pay? Three-seat practice tables: seat 0 plays the captain policy, against the Runner and the Fence.
// "Reader" seat 0 also calls any standing bid that came with a nervous tell; "deaf" seat 0 ignores tells.
// Reports how often each kind of tell came before a lie, and seat 0's win rate both ways.
// Usage: npx tsx tools/sim/tells.ts [tables]
import { Action, POLICIES, Table, act, botView, canCall, createTable, decide, hashSeed, laneCount, playBotTurn, probAtLeast, results } from '../../packages/engine/src';

// tell model under test: nervous with odds NB when the bidder believes it is lying (or is lying, MODE=truth), NH otherwise
const NB = Number(process.env.NB ?? 0.82);
const NH = Number(process.env.NH ?? 0.16);
const MODE = process.env.MODE ?? 'truth';
const READ = Number(process.env.READ ?? 1); // reader calls a nervous bid when its own estimate of the bid is below this
function tellFor(before: Table, next: Table, seat: number, a: Action | undefined) {
  if (!a || a.type !== 'bid') return null;
  const lie = laneCount(next, a.lane) < a.q;
  let believe = lie;
  if (MODE === 'belief') {
    // what the bidder can know: its own boats after its moves, chance for everyone else's
    const v = botView(next, seat);
    believe = probAtLeast(v, a.q, a.lane, new Map(v.rivals.map((r) => [r.seat, Array(8).fill(0.25)]))) < Number(process.env.TH ?? 0.5);
  }
  const r = hashSeed(`tell:${before.seed}:${seat}:${before.events.length}`) / 0xffffffff;
  return { nervous: r < (believe ? NB : NH), bluff: lie };
}
function estimate(t: Table) {
  const v = botView(t, 0);
  return probAtLeast(v, t.bid!.q, t.bid!.lane, new Map(v.rivals.map((r) => [r.seat, Array(8).fill(0.25)])));
}

const N = Number(process.argv[2] ?? 2000);
const FLEET = [
  { name: 'a', cls: 'skiff' },
  { name: 'b', cls: 'freighter' },
  { name: 'c', cls: 'ghost' },
  { name: 'd', cls: 'runner' },
] as any;

function play(seed: number, reader: boolean) {
  let t: Table = createTable({
    seed,
    settings: {},
    seats: [
      { name: 'you', kind: 'bot', policy: 'captain', fleet: FLEET },
      { name: 'Runner', kind: 'bot', policy: 'runner', fleet: FLEET },
      { name: 'Fence', kind: 'bot', policy: 'fence', fleet: FLEET },
    ],
  });
  const stats = { nervous: 0, nervousLies: 0, calm: 0, calmLies: 0, readCalls: 0, readHits: 0 };
  let lastTell: { nervous: boolean } | null = null;
  for (let guard = 0; guard < 400 && t.phase === 'bidding'; guard++) {
    const s = t.toAct;
    if (s === 0) {
      if (reader && lastTell?.nervous && t.bid && canCall(t, 0) && estimate(t) < READ) {
        const lie = (() => {
          const after = act(t, { type: 'call', seat: 0 } as Action);
          const v: any = after.events.find((e) => e.type === 'verdict' && e.i >= t.events.length);
          return v && !v.pass;
        })();
        stats.readCalls++;
        if (lie) stats.readHits++;
        const acts = decide(t, 0, { policy: POLICIES.captain });
        const surrender = (acts.find((a: any) => a.surrender !== undefined) as any)?.surrender;
        t = act(t, { type: 'call', seat: 0, surrender } as Action);
      } else t = playBotTurn(t, 0, act, { policy: POLICIES.captain });
      lastTell = null;
      continue;
    }
    const before = t;
    let last: Action | undefined;
    t = playBotTurn(t, s, (tt, a) => {
      last = a;
      return act(tt, a);
    }, { policy: POLICIES[t.seats[s].policy!] });
    const tell = tellFor(before, t, s, last);
    lastTell = tell;
    if (tell) {
      if (tell.nervous) {
        stats.nervous++;
        if (tell.bluff) stats.nervousLies++;
      } else {
        stats.calm++;
        if (tell.bluff) stats.calmLies++;
      }
    }
  }
  return { won: t.phase === 'finished' && results(t)[0].won, stats };
}

for (const reader of [false, true]) {
  let wins = 0;
  const tot = { nervous: 0, nervousLies: 0, calm: 0, calmLies: 0, readCalls: 0, readHits: 0 };
  for (let i = 0; i < N; i++) {
    const r = play(1000 + i, reader);
    if (r.won) wins++;
    for (const k of Object.keys(tot) as (keyof typeof tot)[]) tot[k] += r.stats[k];
  }
  const p = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');
  console.log(`${reader ? 'reader' : 'deaf  '}: seat 0 wins ${p(wins, N)} | lie after nervous ${p(tot.nervousLies, tot.nervous)} (${tot.nervous}) · lie after calm ${p(tot.calmLies, tot.calm)} (${tot.calm})${reader ? ` | tell calls ${tot.readCalls}, caught a lie ${p(tot.readHits, tot.readCalls)}` : ''}`);
}
