// Plays bot tables on the engine and writes every action with the state expected after it.
// The contract tests replay these and must agree at every step (differential testing).
// Usage: npx tsx tools/traces/make.ts [tables] [out] [firstSeed]
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  Action,
  BoatClass,
  Cell,
  POLICIES,
  Rng,
  SeatSpec,
  Settings,
  Table,
  Trait,
  act,
  createTable,
  decide,
  decideSides,
} from '../../packages/engine/src/index';

const CLS: BoatClass[] = ['skiff', 'freighter', 'ghost', 'runner'];
const TRAITS: (Trait | undefined)[] = [undefined, 'quiet', 'sharp-eyed', 'lucky'];
const FLEETS: BoatClass[][] = [
  ['skiff', 'skiff', 'skiff', 'skiff'],
  ['skiff', 'skiff', 'freighter', 'runner'],
  ['skiff', 'ghost', 'freighter', 'runner'],
  ['freighter', 'skiff', 'ghost', 'skiff'],
  ['runner', 'skiff', 'skiff', 'ghost'],
];
const POLICY_IDS = ['clerk', 'fence', 'colonel', 'runner', 'captain', 'simple'];

type Move = { boat: number; d1: number; d2: number };
interface Step {
  action:
    | { type: 'bid' | 'call'; seat: number; q?: number; lane?: number; surrender: number; moves: Move[]; sides?: number[] }
    | { type: 'ping'; seat: number; target: number; lane: number; answer: number };
  pass?: boolean;
  spotted?: { seat: number; boat: number; row: number; col: number }[];
  after: ReturnType<typeof snapshot>;
}

function snapshot(t: Table, surrendered: Set<string>, sideSalvage: number[]) {
  return {
    phase: t.phase === 'finished' ? 'finished' : 'bidding',
    round: t.round,
    opener: t.opener,
    toAct: t.toAct,
    bid: t.bid ? { q: t.bid.q, lane: t.bid.lane, seat: t.bid.seat } : null,
    winnerTeam: t.winnerTeam,
    seats: t.seats.map((s) => ({
      strikes: s.strikes,
      out: s.out,
      pendingSurrender: s.pendingSurrender,
      alive: s.boats.map((b) => b.alive),
      seized: s.boats.map((b) => surrendered.has(`${s.id}:${b.id}`)),
      pos: s.boats.map((b) => [b.pos.r + 1, b.pos.c + 1]),
      heat: s.boats.map((b) => b.heat),
      grounded: s.boats.map((b) => b.grounded),
      secondMoves: s.secondMoves,
      pingsLeft: s.pingsLeft,
      finds: s.finds,
      sideSalvage: sideSalvage[s.id],
      salvage: s.salvage,
      orderDone: s.orderDone,
    })),
  };
}

function makeTrace(seed: number) {
  const rng = new Rng(seed);
  const crew = seed % 5 === 4;
  const n = crew ? 3 : 2 + (seed % 3);
  const settings: Partial<Settings> = {
    coves: rng.int(3),
    reefs: rng.int(2),
    pingsPerSeat: 1,
    signalsPerSeat: 0,
    crew,
    openingMin: 2,
    strikes: 2,
    heatLimit: 2,
    maxRounds: seed % 7 === 6 ? 4 : 0,
    sides: true,
    orders: true,
  };
  const randCell = (): Cell => ({ r: rng.int(4), c: rng.int(4) });
  const coves = Array.from({ length: settings.coves! }, randCell);
  const reefs = Array.from({ length: settings.reefs! }, randCell);
  const seats: SeatSpec[] = [];
  for (let i = 0; i < n; i++) {
    const fleet = FLEETS[rng.int(FLEETS.length)];
    const traits = fleet.map(() => (rng.next() < 0.25 ? TRAITS[1 + rng.int(3)] : undefined));
    seats.push({
      name: `Seat ${i}`,
      kind: 'bot',
      team: crew ? (i < 2 ? 0 : 1) : undefined,
      fleet: fleet.map((cls, k) => ({ name: `${cls} ${k}`, cls, trait: traits[k] })),
      policy: POLICY_IDS[rng.int(POLICY_IDS.length)],
      placement: [0, 1, 2, 3].map(randCell),
      assignment: rng.shuffle([0, 1, 2, 3]),
      order: { kind: rng.int(8), n: rng.int(8) },
      mods: rng.next() < 0.2 ? { freeExtraMove: true } : rng.next() < 0.15 ? { pingEveryRound: true } : rng.next() < 0.15 ? { extraPings: 1 } : {},
    });
  }
  let t = createTable({ seats, settings, seed, coves, reefs });
  const surrendered = new Set<string>();
  const sideSalvage = t.seats.map(() => 0);
  const steps: Step[] = [];
  let pingsThisTurn = 0;
  const extra = new Rng(seed * 7 + 3);
  for (let guard = 0; guard < 300 && t.phase === 'bidding'; guard++) {
    const seat = t.toAct;
    const pol = POLICIES[t.seats[seat].policy ?? 'simple'];
    const acts = decide(t, seat, { policy: { ...pol, pingWhenUnsure: pol.pingWhenUnsure && pingsThisTurn < 1 } });
    const a = acts[0];
    if (a.type === 'ping') {
      // pings in the traces always ask about the standing bid's lane, as the bots do
      const before = t.events.length;
      t = act(t, a);
      const ans = t.events.slice(before).find((e) => e.type === 'pingAnswer') as any;
      steps.push({ action: { type: 'ping', seat, target: a.target, lane: a.lane, answer: ans.count }, after: snapshot(t, surrendered, sideSalvage) });
      pingsThisTurn++;
      continue;
    }
    pingsThisTurn = 0;
    let main = a as Extract<Action, { type: 'bid' | 'call' }>;
    // Bots rarely run hot. To cover heat, spotting, the Fence and quiet boats, add a random second move often.
    const canMove = main.type === 'call' || t.bid !== null;
    if (canMove && (main.moves?.length ?? 0) < 2 && extra.next() < 0.45) {
      const live = t.seats[seat].boats.filter((b) => b.alive);
      const pickMove = () => ({ boat: live[extra.int(live.length)].id, dirs: [extra.int(5), extra.int(5)] as any });
      const ms = [...(main.moves ?? [])];
      if (ms.length === 0) ms.push(pickMove());
      ms.push(pickMove());
      main = { ...main, moves: ms };
    }
    const moves = (main.moves ?? []).slice(0, 2).map((m) => ({ boat: m.boat, d1: m.dirs[0] ?? 0, d2: m.dirs[1] ?? 0 }));
    let applied: Action = main;
    let sides: number[] | undefined;
    if (main.type === 'call') {
      sides = decideSides(t, seat);
      applied = { ...main, sides: sides as any };
    }
    const before = t.events.length;
    t = act(t, applied);
    const evs = t.events.slice(before);
    for (const e of evs) if (e.type === 'surrender') surrendered.add(`${e.seat}:${e.boat}`);
    const sidesEv = evs.find((e) => e.type === 'sides') as any;
    if (sidesEv) sidesEv.sides.forEach((sd: number, i: number) => sd !== 0 && (sideSalvage[i] += sidesEv.correct[i] ? 1 : -1));
    const verdict = evs.find((e) => e.type === 'verdict') as any;
    steps.push({
      action: {
        type: main.type,
        seat,
        q: main.type === 'bid' ? main.q : undefined,
        lane: main.type === 'bid' ? main.lane : undefined,
        surrender: main.surrender ?? 255,
        moves,
        sides,
      },
      pass: verdict ? verdict.pass : undefined,
      spotted: verdict ? (evs.filter((e) => e.type === 'spotted') as any[]).map((e) => ({ seat: e.seat, boat: e.boat, row: e.pos.r + 1, col: e.pos.c + 1 })) : undefined,
      after: snapshot(t, surrendered, sideSalvage),
    });
  }
  const full = { ...t.settings };
  return {
    seed,
    settings: {
      seats: n,
      openingMin: full.openingMin,
      strikes: full.strikes,
      maxRounds: full.maxRounds,
      heatLimit: full.heatLimit,
      coves: full.coves,
      reefs: full.reefs,
      pingsPerSeat: full.pingsPerSeat,
      signalsPerSeat: crew ? full.signalsPerSeat : 0,
      whispersPerSeat: crew ? full.whispersPerSeat : 0,
      movement: true,
      crew,
      seizeOnLoss: true,
      sides: true,
      orders: true,
    },
    hazards: { coves: coves.map((c) => c.r * 4 + c.c), reefs: reefs.map((c) => c.r * 4 + c.c) },
    seats: seats.map((s) => ({
      team: crew ? s.team! : 100,
      fleet: s.fleet.map((f) => CLS.indexOf(f.cls)),
      traits: s.fleet.map((f) => TRAITS.indexOf(f.trait)),
      rows: s.placement!.map((p) => p.r + 1),
      cols: s.placement!.map((p) => p.c + 1),
      assignment: s.assignment!,
      order: s.order!,
      dealtOrder: t.seats[seats.indexOf(s)].order,
      mods: { freeExtraMove: !!s.mods?.freeExtraMove, pingEveryRound: !!s.mods?.pingEveryRound, extraPings: s.mods?.extraPings ?? 0 },
    })),
    steps,
  };
}

const count = Number(process.argv[2] ?? 12);
const out = process.argv[3] ?? 'packages/contracts/test/fixtures/traces.json';
const first = Number(process.argv[4] ?? 1000);
const traces = Array.from({ length: count }, (_, i) => makeTrace(first + i));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(traces));
const tally = (pred: (s: Step) => boolean) => traces.reduce((n, tr) => n + tr.steps.filter(pred).length, 0);
console.log(
  `${traces.length} tables, ${tally(() => true)} actions: ${tally((s) => s.action.type === 'call')} calls, ${tally((s) => s.action.type === 'ping')} pings, ` +
    `${tally((s) => s.action.type !== 'ping' && (s.action as any).moves.length === 2)} second moves, ${tally((s) => (s.spotted?.length ?? 0) > 0)} spottings -> ${out}`,
);
const finds = traces.reduce((n, tr) => n + (tr.steps.at(-1)?.after.seats.reduce((m, s) => m + s.finds, 0) ?? 0), 0);
const grounded = traces.reduce((n, tr) => n + tr.steps.filter((s) => s.after.seats.some((x) => x.grounded.some(Boolean))).length, 0);
const done = traces.reduce((n, tr) => n + (tr.steps.at(-1)?.after.seats.filter((s) => s.orderDone).length ?? 0), 0);
console.log(`  cove finds ${finds}, steps with a grounded boat ${grounded}, orders done ${done}`);
