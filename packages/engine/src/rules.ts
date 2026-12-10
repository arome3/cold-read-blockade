import { Rng } from './rng';
import {
  Action,
  Bid,
  Boat,
  BoatClass,
  CLASS_INFO,
  Cell,
  DEFAULT_SETTINGS,
  Dir,
  GameEvent,
  Move,
  Seat,
  SeatSpec,
  Settings,
  Side,
  Table,
  inLane,
} from './types';

export class RuleError extends Error {}

const fail = (msg: string): never => {
  throw new RuleError(msg);
};

type EventBody = GameEvent extends infer E ? (E extends GameEvent ? Omit<E, 'i' | 'round'> : never) : never;

function emit(t: Table, e: EventBody) {
  t.events.push({ ...(e as object), i: t.events.length, round: t.round } as GameEvent);
}

export function validateFleet(fleet: BoatClass[]): string | null {
  const counts: Record<string, number> = {};
  for (const c of fleet) counts[c] = (counts[c] ?? 0) + 1;
  for (const [c, n] of Object.entries(counts)) {
    if (n > CLASS_INFO[c as BoatClass].max) return `At most ${CLASS_INFO[c as BoatClass].max} ${c} per fleet`;
  }
  return null;
}

const randCell = (rng: Rng): Cell => ({ r: rng.int(4), c: rng.int(4) });

/**
 * Create a table and place everything. Mirrors `start()` in the contract:
 * positions, class rotation, coves and reefs are all drawn after the seats are fixed.
 */
export function createTable(opts: { seats: SeatSpec[]; settings?: Partial<Settings>; seed: number; opener?: number; coves?: Cell[]; reefs?: Cell[] }): Table {
  const settings: Settings = { ...DEFAULT_SETTINGS, ...opts.settings };
  if (opts.seats.length < 2 || opts.seats.length > 4) fail('A table seats 2 to 4 players');
  // with no seizures and no round limit nothing ever ends a table
  if (!settings.seizeOnLoss && !settings.maxRounds) fail('A table without seizures needs a round limit');
  const rng = new Rng(opts.seed);
  const seats: Seat[] = opts.seats.map((spec, id) => {
    const fleetSpec = spec.fleet.slice(0, settings.boatsPerSeat);
    while (fleetSpec.length < settings.boatsPerSeat) fleetSpec.push({ name: `Skiff ${fleetSpec.length + 1}`, cls: 'skiff' });
    const err = validateFleet(fleetSpec.map((f) => f.cls));
    if (err) fail(`${spec.name}: ${err}`);
    // Hidden assignment: which fleet entry sits on which boat number. On chain the player deals it
    // privately; without one, a random rotation stands in.
    const assignment = spec.assignment ?? null;
    if (assignment) {
      const ok = assignment.length === fleetSpec.length && new Set(assignment).size === assignment.length && assignment.every((k) => k >= 0 && k < fleetSpec.length);
      if (!ok) fail(`${spec.name}: the assignment must use each fleet entry once`);
    }
    const rot = assignment ? 0 : rng.int(fleetSpec.length);
    const boats: Boat[] = fleetSpec.map((_, i) => {
      const f = fleetSpec[assignment ? assignment[i] : (i + rot) % fleetSpec.length];
      const placed = spec.placement?.[i];
      const pos = placed ? { r: Math.min(3, Math.max(0, placed.r)), c: Math.min(3, Math.max(0, placed.c)) } : randCell(rng);
      return { id: i, name: f.name, cls: f.cls, trait: f.trait, pos, heat: 0, grounded: false, alive: true, seized: false, quietUsed: false, track: [pos] };
    });
    const sharp = boats.filter((b) => b.trait === 'sharp-eyed').length;
    return {
      id,
      name: spec.name,
      kind: spec.kind,
      team: spec.team ?? id + 100,
      boats,
      fleet: fleetSpec.map((f) => f.cls),
      strikes: 0,
      out: false,
      pingsLeft: settings.pingsPerSeat + (spec.mods?.extraPings ?? 0) + sharp,
      pingUsedThisRound: false,
      signalsLeft: settings.crew ? settings.signalsPerSeat : 0,
      finds: 0,
      movesThisRound: 0,
      pendingSurrender: false,
      secondMoves: 0,
      whispersLeft: settings.crew ? settings.whispersPerSeat : 0,
      salvage: 0,
      order: null,
      orderDone: null,
      mods: spec.mods ?? {},
      policy: spec.policy,
    };
  });
  // Coves and reefs: drawn in secret, or handed over by the table's creator (the Strait's caches).
  const coves = (opts.coves ?? Array.from({ length: settings.coves }, () => randCell(rng))).map((pos) => ({ pos: { ...pos }, claimed: false }));
  const reefs = (opts.reefs ?? Array.from({ length: settings.reefs }, () => randCell(rng))).map((p) => ({ ...p }));
  // Secret orders, drawn last so earlier draws stay the same with orders on or off.
  if (settings.orders) {
    seats.forEach((seat, i) => {
      const o = opts.seats[i].order ?? { kind: rng.int(8), n: rng.int(8) };
      seat.order = { kind: fixOrder(o.kind, seat.fleet), n: o.n };
    });
  }
  const opener = opts.opener ?? 0;
  const t: Table = {
    settings,
    seats,
    coves,
    reefs,
    round: 1,
    opener,
    toAct: opener,
    bid: null,
    phase: 'bidding',
    events: [],
    spotted: [],
    winnerTeam: null,
    sealedCounts: [],
    rng: rng.state,
    seed: opts.seed,
    spec: structuredClone({ seats: opts.seats, settings: opts.settings ?? {}, seed: opts.seed, opener: opts.opener, coves: opts.coves, reefs: opts.reefs }),
    actions: [],
  };
  emit(t, { type: 'start', seats: seats.length });
  return t;
}

/** An order the fleet cannot complete is replaced by the next one. */
export function fixOrder(kind: number, fleet: BoatClass[]): number {
  if (kind === 2 && !fleet.includes('freighter')) return 3;
  if (kind === 7 && !fleet.includes('ghost')) return 0;
  return kind;
}

export const aliveBoats = (s: Seat) => s.boats.filter((b) => b.alive);
export const totalHulls = (t: Table) =>
  t.seats.filter((s) => !s.out).reduce((n, s) => n + aliveBoats(s).reduce((m, b) => m + CLASS_INFO[b.cls].hull, 0), 0);

/** Highest quantity a bid may name: every hull that could still be on the chart. */
export function maxQuantity(t: Table): number {
  return t.seats
    .filter((s) => !s.out)
    .reduce((n, s) => {
      const live = aliveBoats(s).length;
      const hulls = [...s.fleet].map((c) => CLASS_INFO[c].hull).sort((a, b) => b - a);
      return n + hulls.slice(0, live).reduce((a, b) => a + b, 0);
    }, 0);
}

/** The opening minimum, lowered when so few hulls are left that it could never be met. */
export function openingMin(t: Table): number {
  return Math.max(1, Math.min(t.settings.openingMin, maxQuantity(t)));
}

export function isHigher(q: number, lane: number, prev: Bid | null, openingMin: number): boolean {
  if (!prev) return q >= openingMin;
  return q > prev.q || (q === prev.q && lane > prev.lane);
}

export function legalBids(t: Table): { q: number; lane: number }[] {
  const out: { q: number; lane: number }[] = [];
  const max = maxQuantity(t);
  for (let q = 1; q <= max; q++) for (let lane = 0; lane < 8; lane++) if (isHigher(q, lane, t.bid, openingMin(t))) out.push({ q, lane });
  return out;
}

export function nextAlive(t: Table, from: number): number {
  const n = t.seats.length;
  for (let k = 1; k <= n; k++) {
    const s = t.seats[(from + k) % n];
    if (!s.out) return s.id;
  }
  return from;
}

export function canCall(t: Table, seat: number): boolean {
  if (!t.bid || t.phase !== 'bidding' || t.toAct !== seat) return false;
  // Partners may not call each other, unless no legal raise is left.
  if (t.settings.crew && t.seats[t.bid.seat].team === t.seats[seat].team) return legalBids(t).length === 0;
  return true;
}

export function pingAvailable(t: Table, seat: number): boolean {
  const s = t.seats[seat];
  return s.pingsLeft > 0 || (!!s.mods.pingEveryRound && !s.pingUsedThisRound);
}

function step(p: Cell, d: Dir): Cell {
  const n = { ...p };
  if (d === 1) n.r = Math.max(0, p.r - 1);
  else if (d === 2) n.r = Math.min(3, p.r + 1);
  else if (d === 3) n.c = Math.max(0, p.c - 1);
  else if (d === 4) n.c = Math.min(3, p.c + 1);
  return n;
}

const sameCell = (a: Cell, b: Cell) => a.r === b.r && a.c === b.c;

function applyMoves(t: Table, seat: Seat, moves: Move[] | undefined, allowed: boolean) {
  if (!moves || moves.length === 0) return;
  if (!t.settings.movement) fail('Movement is off at this table');
  if (!allowed) fail('The opening bid carries no move');
  if (moves.length > 2) fail('At most two moves per action');
  moves.forEach((m, idx) => {
    const boat = seat.boats[m.boat];
    if (!boat || !boat.alive) fail('No such boat');
    const extra = idx === 1;
    let heatGain = 0;
    if (extra) {
      // Order matters for the contract: the Fence's free move is public, the rest is hidden.
      seat.secondMoves += 1;
      if (seat.mods.freeExtraMove && seat.movesThisRound === 0) seat.movesThisRound = 1;
      else if (boat.cls === 'ghost') heatGain = 0; // the Ghost never runs hot
      else if (boat.trait === 'quiet' && !boat.quietUsed) boat.quietUsed = true;
      else heatGain = 1;
    }
    const from = { ...boat.pos };
    const wasGrounded = boat.grounded;
    if (wasGrounded) {
      boat.grounded = false;
    } else {
      const steps = CLASS_INFO[boat.cls].steps;
      let p = boat.pos;
      for (const d of m.dirs.slice(0, steps)) p = step(p, (d >= 0 && d <= 4 ? d : 0) as Dir);
      boat.pos = p;
      const cove = t.coves.find((c) => !c.claimed && sameCell(c.pos, p));
      if (cove && boat.cls !== 'ghost') {
        cove.claimed = true;
        cove.by = { seat: seat.id, boat: boat.id };
        seat.finds += boat.trait === 'lucky' ? 2 : 1;
        emit(t, { type: 'find', seat: seat.id, boat: boat.id, pos: { ...p }, to: [seat.id] });
      }
      if (boat.cls !== 'ghost' && t.reefs.some((r) => sameCell(r, p))) {
        boat.grounded = true;
        emit(t, { type: 'aground', seat: seat.id, boat: boat.id, pos: { ...p }, to: [seat.id] });
      }
    }
    boat.track.push({ ...boat.pos });
    boat.heat += heatGain;
    if (boat.heat >= t.settings.heatLimit) {
      boat.heat = 0;
      if (!t.spotted.some((s) => s.seat === seat.id && s.boat === boat.id)) t.spotted.push({ seat: seat.id, boat: boat.id });
    }
    emit(t, { type: 'moved', seat: seat.id, boat: boat.id, heat: boat.heat, extra });
    // Private to the mover. `dest` is the new cell; `to` is the recipient list.
    emit(t, { type: 'moveDetail', seat: seat.id, boat: boat.id, from, dest: { ...boat.pos }, grounded: boat.grounded, wasGrounded, to: [seat.id] });
  });
}

function surrender(t: Table, seat: Seat, boatId: number | undefined) {
  if (!seat.pendingSurrender) return;
  const live = aliveBoats(seat);
  let boat = boatId !== undefined ? seat.boats[boatId] : undefined;
  if (!boat || !boat.alive) boat = live[live.length - 1];
  boat.alive = false;
  boat.seized = true;
  seat.pendingSurrender = false;
  t.spotted = t.spotted.filter((s) => !(s.seat === seat.id && s.boat === boat!.id));
  emit(t, { type: 'surrender', seat: seat.id, boat: boat.id });
}

export function laneCount(t: Table, lane: number): number {
  let n = 0;
  for (const s of t.seats) if (!s.out) for (const b of s.boats) if (b.alive && inLane(b.pos, lane)) n += CLASS_INFO[b.cls].hull;
  return n;
}

function checkEnd(t: Table): boolean {
  if (t.settings.crew) {
    const crewOut = t.seats.some((s) => s.team === 0 && s.out);
    if (crewOut) return end(t, 1, 'a crew member is out');
    const bossLeft = t.seats.some((s) => s.team === 1 && !s.out);
    if (!bossLeft) return end(t, 0, 'the boss is out');
    return false;
  }
  const teams = new Set(t.seats.filter((s) => !s.out).map((s) => s.team));
  if (teams.size <= 1) return end(t, teams.size ? [...teams][0] : null, 'last fleet standing');
  return false;
}

function end(t: Table, team: number | null, reason: string): true {
  t.phase = 'finished';
  t.winnerTeam = team;
  for (const s of t.seats) {
    s.salvage += s.finds;
    if (s.order) {
      s.orderDone = judgeOrder(t, s);
      if (s.orderDone) s.salvage += 2;
      emit(t, { type: 'order', seat: s.id, kind: s.order.kind, n: s.order.n, done: s.orderDone });
    }
  }
  emit(t, { type: 'end', winnerTeam: team, reason });
  return true;
}

/** Whether a seat's secret order is done, judged on the final state. */
export function judgeOrder(t: Table, s: Seat): boolean {
  const o = s.order!;
  const live = aliveBoats(s);
  const verdicts = t.events.filter((e) => e.type === 'verdict') as Extract<GameEvent, { type: 'verdict' }>[];
  switch (o.kind) {
    case 0:
      return live.filter((b) => b.pos.c === o.n % 4).reduce((n, b) => n + CLASS_INFO[b.cls].hull, 0) >= 2;
    case 1:
      return !live.some((b) => inLane(b.pos, o.n));
    case 2:
      return !s.boats.some((b) => b.cls === 'freighter' && b.seized);
    case 3:
      return !verdicts.some((v) => v.bid.seat === s.id && !v.pass);
    case 4:
      return verdicts.some((v) => v.caller === s.id && !v.pass);
    case 5:
      return s.finds > 0;
    case 6:
      return s.secondMoves === 0;
    case 7:
      return live.some((b) => b.cls === 'ghost' && b.pos.r === o.n % 4);
  }
  return false;
}

function newRound(t: Table, opener: number) {
  t.round += 1;
  t.bid = null;
  t.opener = opener;
  t.toAct = opener;
  for (const s of t.seats) {
    s.movesThisRound = 0;
    s.pingUsedThisRound = false;
  }
  if (t.settings.maxRounds && t.round > t.settings.maxRounds) end(t, null, 'rounds over');
}

function eliminate(t: Table, seat: Seat, reason: 'strikes' | 'timeout' | 'no-boats') {
  seat.out = true;
  // The final lost sweep (or a timeout) still costs one boat; the rest sail home.
  const live = aliveBoats(seat);
  if (live.length) {
    const order: BoatClass[] = ['skiff', 'ghost', 'runner', 'freighter'];
    const taken = [...live].sort((a, b) => order.indexOf(a.cls) - order.indexOf(b.cls))[0];
    taken.seized = true;
  }
  for (const b of seat.boats) b.alive = false;
  seat.pendingSurrender = false;
  t.spotted = t.spotted.filter((s) => s.seat !== seat.id);
  emit(t, { type: 'out', seat: seat.id, reason });
}

/** Apply one action. Returns a new table; the input is never changed. */
export function act(table: Table, a: Action): Table {
  if (table.phase !== 'bidding') fail('The table has ended');
  const t: Table = structuredClone(table);
  const seat = t.seats[a.seat];
  if (!seat || seat.out) fail('That seat is not in play');
  t.actions.push(structuredClone(a));

  switch (a.type) {
    case 'ping': {
      if (t.toAct !== a.seat) fail('Ping on your own turn');
      const target = t.seats[a.target];
      if (!target || target.out || target.id === a.seat) fail('Choose a rival in play');
      if (a.lane < 0 || a.lane > 7) fail('No such lane');
      if (seat.mods.pingEveryRound && !seat.pingUsedThisRound) seat.pingUsedThisRound = true;
      else if (seat.pingsLeft > 0) seat.pingsLeft -= 1;
      else fail('No pings left');
      const count = aliveBoats(target).filter((b) => inLane(b.pos, a.lane)).length;
      emit(t, { type: 'ping', seat: a.seat, target: a.target });
      emit(t, { type: 'pingAnswer', seat: a.seat, target: a.target, lane: a.lane, count, to: [a.seat] });
      return t;
    }
    case 'signal': {
      if (!t.settings.crew) fail('Signals are for crew tables');
      const partner = t.seats.find((s) => s.team === seat.team && s.id !== seat.id && !s.out);
      if (!partner) fail('No partner in play');
      if (seat.signalsLeft <= 0) fail('No signals left');
      const boat = seat.boats[a.boat];
      if (!boat || !boat.alive) fail('No such boat');
      seat.signalsLeft -= 1;
      emit(t, { type: 'signal', seat: seat.id, partner: partner!.id });
      emit(t, { type: 'signalDetail', seat: seat.id, boat: boat.id, pos: { ...boat.pos }, to: [partner!.id, seat.id] });
      return t;
    }
    case 'whisper': {
      if (!t.settings.crew) fail('Whispers are for crew tables');
      const partner = t.seats.find((s) => s.team === seat.team && s.id !== seat.id && !s.out);
      if (!partner) fail('No partner in play');
      if (seat.whispersLeft <= 0) fail('No whispers left');
      if (a.lane < 0 || a.lane > 7) fail('No such lane');
      seat.whispersLeft -= 1;
      emit(t, { type: 'whisper', seat: seat.id, partner: partner!.id });
      emit(t, { type: 'whisperDetail', seat: seat.id, lane: a.lane, to: [partner!.id, seat.id] });
      return t;
    }
    case 'timeout': {
      if (t.toAct !== a.seat) fail('Only the player to act can time out');
      eliminate(t, seat, 'timeout');
      if (checkEnd(t)) return t;
      const nxt = nextAlive(t, a.seat);
      if (t.bid && t.bid.seat === nxt && t.seats.filter((s) => !s.out).length >= 2) {
        // The bid came back to its owner: the round resets with them opening.
        newRound(t, nxt);
      } else {
        t.toAct = nxt;
        if (!t.bid) t.opener = nxt;
      }
      return t;
    }
    case 'bid': {
      if (t.toAct !== a.seat) fail('Not your turn');
      if (seat.pendingSurrender) surrender(t, seat, a.surrender);
      if (aliveBoats(seat).length === 0) {
        eliminate(t, seat, 'no-boats');
        checkEnd(t);
        return t;
      }
      if (a.lane < 0 || a.lane > 7 || !Number.isInteger(a.q)) fail('No such bid');
      if (a.q > maxQuantity(t)) fail('More hulls than could be on the chart');
      if (!isHigher(a.q, a.lane, t.bid, openingMin(t))) fail(t.bid ? 'A raise must be higher' : `Open at ${openingMin(t)} or more`);
      applyMoves(t, seat, a.moves, t.bid !== null);
      t.bid = { q: a.q, lane: a.lane, seat: a.seat };
      emit(t, { type: 'bid', seat: a.seat, q: a.q, lane: a.lane });
      t.toAct = nextAlive(t, a.seat);
      return t;
    }
    case 'call': {
      if (!t.bid) fail('Nothing to call');
      if (t.toAct !== a.seat) fail('Not your turn');
      if (!canCall(t, a.seat)) fail('You may not call your partner');
      if (seat.pendingSurrender) surrender(t, seat, a.surrender);
      applyMoves(t, seat, a.moves, true);
      const bid = t.bid!;
      emit(t, { type: 'call', seat: a.seat, bid: { ...bid } });
      const count = laneCount(t, bid.lane);
      const pass = count >= bid.q;
      const loser = pass ? a.seat : bid.seat;
      // Only the verdict is public. The count goes to a sealed ledger that stands for the
      // encrypted value: the replay recomputes it from the tracks once the table ends.
      emit(t, { type: 'verdict', bid: { ...bid }, caller: a.seat, pass, loser });
      t.sealedCounts.push(count);
      if (t.settings.sides) {
        // Every seat in play but not in the call sealed a side; they open with the verdict.
        const sides: Side[] = t.seats.map((s) => (s.out || s.id === a.seat || s.id === bid.seat ? 0 : ((a.sides?.[s.id] ?? 0) as Side)));
        const correct = sides.map((sd) => (sd === 1 && pass) || (sd === 2 && !pass));
        sides.forEach((sd, i) => {
          if (sd !== 0) t.seats[i].salvage += correct[i] ? 1 : -1;
        });
        if (sides.some((sd) => sd !== 0) || t.seats.some((s) => !s.out && s.id !== a.seat && s.id !== bid.seat)) emit(t, { type: 'sides', sides, correct });
      }
      for (const sp of t.spotted) {
        const b = t.seats[sp.seat].boats[sp.boat];
        if (b.alive) emit(t, { type: 'spotted', seat: sp.seat, boat: sp.boat, pos: { ...b.pos } });
      }
      t.spotted = [];
      const ls = t.seats[loser];
      if (!ls.out && t.settings.seizeOnLoss) {
        ls.strikes += 1;
        if (ls.strikes >= t.settings.strikes || aliveBoats(ls).length <= 1) eliminate(t, ls, aliveBoats(ls).length <= 1 && ls.strikes < t.settings.strikes ? 'no-boats' : 'strikes');
        else ls.pendingSurrender = true;
      }
      if (checkEnd(t)) return t;
      newRound(t, ls.out ? nextAlive(t, loser) : loser);
      return t;
    }
  }
  return fail('Unknown action');
}

/** Events a seat is allowed to see. */
export function visibleEvents(t: Table, seat: number): GameEvent[] {
  return t.events.filter((e) => !e.to || e.to.includes(seat));
}

export interface SeatResult {
  seat: number;
  won: boolean;
  out: boolean;
  lostSweeps: number;
  finds: number;
  boatsLost: string[];
  boatsLeft: string[];
}

export function results(t: Table): SeatResult[] {
  return t.seats.map((s) => ({
    seat: s.id,
    won: t.winnerTeam !== null && t.winnerTeam === s.team,
    out: s.out,
    lostSweeps: t.events.filter((e) => e.type === 'verdict' && e.loser === s.id).length,
    finds: s.finds,
    boatsLost: s.boats.filter((b) => b.seized).map((b) => b.name),
    boatsLeft: s.boats.filter((b) => !b.seized).map((b) => b.name),
  }));
}
