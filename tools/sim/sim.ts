// Balance simulation on the full engine: bot-against-bot tables and whole voyages.
// Usage: npx tsx tools/sim/sim.ts [tables] [voyages]

import {
  Action,
  BoatClass,
  POLICIES,
  Policy,
  Rng,
  SeatSpec,
  Table,
  Voyage,
  act,
  aliveFleet,
  chooseStop,
  createTable,
  createVoyage,
  finishTable,
  harbourRansom,
  informant,
  leaveStop,
  marketBuy,
  pickReward,
  playBotTurn,
  startTable,
  takeDeal,
  validateFleet,
  maxQuantity,
  Economy,
  ECONOMY_DEFAULT,
  ECONOMY_SPEC,
} from '../../packages/engine/src';

const N_TABLES = Number(process.argv[2] ?? 3000);
const N_VOYAGES = Number(process.argv[3] ?? 1000);
const pct = (a: number, b: number) => (b ? `${((100 * a) / b).toFixed(1)}%` : '-');

function randomFleet(rng: Rng): BoatClass[] {
  for (;;) {
    const f = Array.from({ length: 4 }, () => rng.pick(['skiff', 'skiff', 'freighter', 'ghost', 'runner'] as BoatClass[]));
    if (!validateFleet(f)) return f;
  }
}

function aliveOrder(t: Table, from: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < t.seats.length; k++) {
    const s = (from + k) % t.seats.length;
    if (!t.seats[s].out) out.push(s);
  }
  return out;
}

interface TableOpts {
  label: string;
  classes: boolean;
  coves: number;
  /** Force every opener to repeat the bid that just passed, to test the lock-bid problem. */
  rebid?: boolean;
  movement?: boolean;
}

function tableSim(o: TableOpts) {
  const rng = new Rng(12345);
  const policyIds = ['runner', 'clerk', 'fence', 'colonel', 'captain'];
  let verdicts = 0, passes = 0, rounds = 0, actions = 0, heat = 0, spotted = 0, finds = 0, aground = 0, tables = 0;
  let rebids = 0, rebidTrue = 0;
  const winnerRel = [0, 0, 0];
  const loserPos = [0, 0, 0];
  const actedPos = [0, 0, 0];
  const calledQ: Record<number, number> = {};
  const winsByClass: Record<string, [number, number]> = { freighter: [0, 0], ghost: [0, 0], runner: [0, 0], none: [0, 0] };
  for (let g = 0; g < N_TABLES; g++) {
    const seats: SeatSpec[] = [0, 1, 2].map((i) => {
      const fleet = o.classes ? randomFleet(rng) : (['skiff', 'skiff', 'skiff', 'skiff'] as BoatClass[]);
      return { name: `S${i}`, kind: 'bot', fleet: fleet.map((cls, k) => ({ name: `${i}-${k}`, cls })), policy: rng.pick(policyIds) };
    });
    let t: Table = createTable({ seats, seed: rng.int(1e9), settings: { coves: o.coves, reefs: o.coves ? 1 : 0, movement: o.movement ?? true }, opener: rng.int(3) });
    const firstOpener = t.opener;
    let lastPassed = null as { q: number; lane: number } | null;
    let forcedThisRound = false;
    while (t.phase === 'bidding' && t.events.length < 2000) {
      const roundOpener = t.opener;
      const order = aliveOrder(t, roundOpener);
      const verdictsBefore = t.sealedCounts.length;
      if (!t.bid) forcedThisRound = false;
      if (o.rebid && !t.bid && lastPassed && lastPassed.q >= t.settings.openingMin && lastPassed.q <= maxQuantity(t)) {
        const s = t.seats[t.toAct];
        const surrender = s.pendingSurrender ? s.boats.find((b) => b.alive)!.id : undefined;
        const a: Action = { type: 'bid', seat: t.toAct, q: lastPassed.q, lane: lastPassed.lane, surrender };
        t = act(t, a);
        forcedThisRound = true;
        rebids++;
      } else {
        const seat = t.toAct;
        actedPos[order.indexOf(seat)]++;
        t = playBotTurn(t, seat, act);
      }
      if (t.sealedCounts.length > verdictsBefore) {
        const v = t.events.filter((e) => e.type === 'verdict').slice(-1)[0];
        if (v.type === 'verdict') {
          verdicts++;
          if (v.pass) passes++;
          if (forcedThisRound && v.bid.q === lastPassed?.q && v.bid.lane === lastPassed?.lane && v.pass) rebidTrue++;
          calledQ[v.bid.q] = (calledQ[v.bid.q] ?? 0) + 1;
          loserPos[order.indexOf(v.loser)]++;
          lastPassed = v.pass ? { q: v.bid.q, lane: v.bid.lane } : null;
        }
      }
    }
    tables++;
    rounds += t.round;
    actions += t.actions.length;
    for (const e of t.events) {
      if (e.type === 'moved' && e.extra) heat++;
      if (e.type === 'spotted') spotted++;
      if (e.type === 'find') finds++;
      if (e.type === 'aground') aground++;
    }
    const winner = t.seats.find((s) => !s.out);
    if (winner) {
      winnerRel[(winner.id - firstOpener + 3) % 3]++;
      for (const s of t.seats) {
        const special = s.fleet.some((c) => c !== 'skiff') ? s.fleet.filter((c) => c !== 'skiff') : ['none'];
        for (const c of special) {
          winsByClass[c][1]++;
          if (s.id === winner.id) winsByClass[c][0]++;
        }
      }
    }
  }
  console.log(`\n== Tables: ${o.label} (${tables} tables)`);
  console.log(` sweeps per table ${(verdicts / tables).toFixed(2)} · bot actions per table ${(actions / tables).toFixed(1)} · bid true when called ${pct(passes, verdicts)}`);
  if (o.rebid) console.log(` REPEATED BID still true when it was called: ${pct(rebidTrue, rebids)} (n=${rebids})`);
  console.log(` loser by position in the round (opener / 2nd / 3rd): ${loserPos.map((n) => pct(n, verdicts)).join(' / ')}`);
  console.log(` turns taken by position (opener / 2nd / 3rd): ${actedPos.map((n) => pct(n, actedPos.reduce((a, b) => a + b, 0))).join(' / ')}`);
  console.log(` table winner by seat from the first opener: ${winnerRel.map((n) => pct(n, tables)).join(' / ')}`);
  console.log(` called quantities: ${Object.entries(calledQ).sort((a, b) => +a[0] - +b[0]).filter(([, n]) => n / verdicts > 0.004).map(([q, n]) => `${q}: ${pct(n, verdicts)}`).join(' · ')}`);
  console.log(` second moves per table ${(heat / tables).toFixed(2)} · boats spotted ${(spotted / tables).toFixed(2)} · cove finds ${(finds / tables).toFixed(2)} · groundings ${(aground / tables).toFixed(2)}`);
  if (o.classes) console.log(` table win rate by special boat in the fleet (even = 33.3%): ${Object.entries(winsByClass).map(([c, [w, n]]) => `${c} ${pct(w, n)}`).join(' · ')}`);
}

// ---- Voyage simulation: a bot plays the player's seat ----

function playerPolicy(skill: 'careful' | 'bold'): Policy {
  return skill === 'careful' ? { ...POLICIES.clerk, id: 'player', name: 'Player' } : { ...POLICIES.runner, id: 'player', name: 'Player' };
}

interface VoyageStats { v: Voyage; tables: number; won: number; byStop: Record<string, [number, number]> }

function runVoyage(seed: number, skill: 'careful' | 'bold', economy: Partial<Economy>): VoyageStats {
  const rng = new Rng(seed);
  let v = createVoyage({
    seed,
    economy,
    fleet: [
      { name: 'Marlin', cls: 'skiff' },
      { name: 'Heron', cls: 'freighter' },
      { name: 'Wisp', cls: 'ghost' },
      { name: 'Dart', cls: 'runner' },
    ],
  });
  let tables = 0, won = 0;
  const byStop: Record<string, [number, number]> = {};
  for (let guard = 0; guard < 80 && v.status !== 'cleared' && v.status !== 'lost'; guard++) {
    if (v.status === 'route') {
      const opts = v.step === 1 ? ['informant', 'cove'] : ['market', 'harbour'];
      v = chooseStop(v, rng.pick(opts) as never);
      continue;
    }
    if (v.status === 'reward') {
      v = pickReward(v, v.rewardOptions.includes('crate') ? 'crate' : v.rewardOptions[0]);
      continue;
    }
    if (v.stop === 'informant') {
      try { v = informant(v, 'habit'); } catch { v = leaveStop(v); }
      continue;
    }
    if (v.stop === 'market') {
      try { if (v.fleet.some((b) => !b.alive) && v.crates > 3) v = marketBuy(v, 'replace'); } catch { /* ignore */ }
      v = leaveStop(v);
      continue;
    }
    if (v.stop === 'harbour') {
      const lost = v.fleet.find((b) => !b.alive);
      try { if (lost && v.crates > 3) v = harbourRansom(v, lost.name); } catch { /* ignore */ }
      v = leaveStop(v);
      continue;
    }
    if (v.stop === 'boss' && v.act === 1 && !v.dealTaken[1] && v.crates > 6 && rng.next() < 0.3) {
      v = takeDeal(v);
      continue;
    }
    const started = startTable(v, 'Player');
    if (!started) break;
    let t = started.table;
    while (t.phase === 'bidding' && t.events.length < 3000) {
      const seat = t.toAct;
      try { t = playBotTurn(t, seat, act, {
        policy: seat === 0 ? playerPolicy(skill) : started.plan.policies[seat],
        humanSeat: 0,
        humanFalseRate: v.record.called ? v.record.false / v.record.called : undefined,
      }); } catch (e) { console.log('ERR', String(e), JSON.stringify({ act: v.act, stop: v.stop, bid: t.bid, seat, maxQ: maxQuantity(t), settings: t.settings, fleets: t.seats.map(s => [s.fleet, s.boats.filter(b=>b.alive).length, s.pendingSurrender]) })); process.exit(1); }
    }
    tables++;
    const key = v.stop === 'boss' ? `boss${v.act + 1}` : v.stop!;
    byStop[key] ??= [0, 0];
    byStop[key][1]++;
    if (t.winnerTeam === t.seats[0].team) {
      won++;
      byStop[key][0]++;
    }
    v = finishTable(v, t);
  }
  return { v, tables, won, byStop };
}

function voyageSim(skill: 'careful' | 'bold', economy: Partial<Economy>, label: string) {
  let cleared = 0, lostCrates = 0, lostFleet = 0, crates = 0, tables = 0, won = 0;
  const reached = [0, 0, 0];
  const endings = { rich: 0, middling: 0, thin: 0 };
  const byStop: Record<string, [number, number]> = {};
  for (let i = 0; i < N_VOYAGES; i++) {
    const r = runVoyage(1000 + i, skill, economy);
    tables += r.tables;
    won += r.won;
    for (const [k, [w, n]] of Object.entries(r.byStop)) {
      byStop[k] ??= [0, 0];
      byStop[k][0] += w;
      byStop[k][1] += n;
    }
    reached[r.v.act]++;
    if (r.v.status === 'cleared') {
      cleared++;
      crates += r.v.crates;
      if (r.v.crates >= 10) endings.rich++;
      else if (r.v.crates >= 6) endings.middling++;
      else endings.thin++;
    } else if (r.v.crates <= 0) lostCrates++;
    else lostFleet++;
  }
  console.log(`\n== Voyages: ${label}, a ${skill} bot in the player's seat (${N_VOYAGES} runs)`);
  console.log(` cleared ${pct(cleared, N_VOYAGES)} · lost on crates ${pct(lostCrates, N_VOYAGES)} · lost on fleet ${pct(lostFleet, N_VOYAGES)} · tables per run ${(tables / N_VOYAGES).toFixed(1)} · tables won ${pct(won, tables)}`);
  console.log(` furthest act reached: I ${pct(reached[0], N_VOYAGES)} · II ${pct(reached[1], N_VOYAGES)} · III ${pct(reached[2], N_VOYAGES)}`);
  console.log(` win rate by table: ${['patrol', 'boss1', 'boss2', 'boss3'].filter((k) => byStop[k]).map((k) => `${k} ${pct(byStop[k][0], byStop[k][1])}`).join(' · ')}`);
  if (cleared) console.log(` endings: rich ${pct(endings.rich, cleared)} · middling ${pct(endings.middling, cleared)} · thin ${pct(endings.thin, cleared)} · average crates ${(crates / cleared).toFixed(1)}`);
}

const which = process.argv[4] ?? 'all';
if (which === 'all' || which === 'tables') {
  tableSim({ label: 'plain boats, no coves', classes: false, coves: 0 });
  tableSim({ label: 'full rules: classes, heat, coves, reefs', classes: true, coves: 2 });
  tableSim({ label: 'lock-bid test, movement OFF', classes: false, coves: 0, rebid: true, movement: false });
  tableSim({ label: 'lock-bid test, movement ON', classes: false, coves: 0, rebid: true });
}
if (which === 'all' || which === 'voyage') {
  const variants: [string, Partial<Economy>][] = [
    ['economy as first specified', ECONOMY_SPEC],
    ['boats lost only on knockout, patrol win +1 (new default)', ECONOMY_DEFAULT],
    ['boats lost only on knockout, patrol win +2', { ...ECONOMY_DEFAULT, patrolBonus: 2 }],
  ];
  for (const [label, e] of variants) for (const skill of ['careful', 'bold'] as const) voyageSim(skill, e, label);
}
