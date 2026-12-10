// Does reading each rival pay, with the tell patterns the game ships (apps/prototype/src/tells.ts TELL_PROFILE)?
// Seat 0 plays the captain policy against two copies of one rival. Three players for seat 0:
//   deaf     ignores tells;
//   naive    calls any bid that came with a nervous tell (the classic read);
//   learned  calls on the tell that, for this rival, signals a lie (nervous for most, calm for the Runner,
//            and ignores the Colonel), which is what the rival file teaches.
// A tell call is made only when seat 0's own estimate of the bid is below READ, as a sane player would.
// Usage: npx tsx tools/sim/rivals.ts [tables per rival]
import { Action, POLICIES, Table, act, botView, canCall, createTable, decide, playBotTurn, probAtLeast, results } from '../../packages/engine/src';
import { TELL_PROFILE, tellFor } from '../../apps/prototype/src/tells';

const N = Number(process.argv[2] ?? 1500);
const READ = Number(process.env.READ ?? 0.75);
const FLEET = [
  { name: 'a', cls: 'skiff' },
  { name: 'b', cls: 'freighter' },
  { name: 'c', cls: 'ghost' },
  { name: 'd', cls: 'runner' },
] as any;
type Reader = 'deaf' | 'naive' | 'learned';
const calls = { n: 0, hits: 0, bids: 0, lies: 0 };

function estimate(t: Table) {
  const v = botView(t, 0);
  return probAtLeast(v, t.bid!.q, t.bid!.lane, new Map(v.rivals.map((r) => [r.seat, Array(8).fill(0.25)])));
}
function signalsLie(rival: string, nervous: boolean, reader: Reader) {
  if (reader === 'deaf') return false;
  if (reader === 'naive') return nervous;
  const p = TELL_PROFILE[rival];
  if (Math.abs(p.lie - p.honest) < 0.2) return false; // a wall: his tells mean little
  return p.lie > p.honest ? nervous : !nervous;
}

function play(seed: number, rival: string, reader: Reader) {
  let t: Table = createTable({
    seed,
    settings: { strikes: 3 },
    seats: [
      { name: 'you', kind: 'bot', policy: 'captain', fleet: FLEET },
      { name: 'r1', kind: 'bot', policy: rival, fleet: FLEET },
      { name: 'r2', kind: 'bot', policy: rival, fleet: FLEET },
    ],
  });
  let lastTell: { nervous: boolean } | null = null;
  for (let guard = 0; guard < 400 && t.phase === 'bidding'; guard++) {
    const s = t.toAct;
    if (s === 0) {
      if (lastTell && t.bid && canCall(t, 0) && signalsLie(rival, lastTell.nervous, reader) && estimate(t) < READ) {
        const acts = decide(t, 0, { policy: POLICIES.captain });
        const surrender = (acts.find((a: any) => a.surrender !== undefined) as any)?.surrender;
        const before = t.events.length;
        t = act(t, { type: 'call', seat: 0, surrender } as Action);
        calls.n++;
        if (t.events.some((e: any, k: number) => k >= before && e.type === 'verdict' && !e.pass)) calls.hits++;
      } else t = playBotTurn(t, 0, act, { policy: POLICIES.captain });
      lastTell = null;
      continue;
    }
    const before = t;
    let last: Action | undefined;
    t = playBotTurn(t, s, (tt, a) => ((last = a), act(tt, a)), { policy: POLICIES[rival] });
    lastTell = tellFor(before, t, s, last);
    if (lastTell) { calls.bids++; if (lastTell.bluff) calls.lies++; }
  }
  return t.phase === 'finished' && results(t)[0].won;
}

const pct = (a: number) => `${((100 * a) / N).toFixed(1)}%`.padStart(6);
console.log(`seat 0 win rate against two of each rival, ${N} tables each (chance alone: 33.3%)`);
console.log('rival     deaf    naive  learned');
for (const rival of ['clerk', 'fence', 'colonel', 'runner']) {
  const row = (['deaf', 'naive', 'learned'] as Reader[]).map((r) => {
    let w = 0;
    Object.assign(calls, { n: 0, hits: 0, bids: 0, lies: 0 });
    for (let i = 0; i < N; i++) if (play(7000 + i, rival, r)) w++;
    return `${pct(w)} (${calls.n} tell calls, ${calls.n ? Math.round((100 * calls.hits) / calls.n) : 0}% caught; lies ${Math.round((100 * calls.lies) / Math.max(1, calls.bids))}% of bids)`;
  });
  console.log(`${rival.padEnd(8)} ${row.join('  ')}`);
}
