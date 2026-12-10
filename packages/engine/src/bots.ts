// Deterministic bot policies. A bot sees only what a player in its seat could see:
// its own boats, public events and its own private answers. `botView` enforces that,
// so the post-game audit can re-run a bot from public data plus its own boats.

import { Rng, hashSeed } from './rng';
import { aliveBoats, canCall, isHigher, maxQuantity, nextAlive, pingAvailable } from './rules';
import { Action, BoatClass, CLASS_INFO, Cell, Dir, GameEvent, Move, Side, Table, inLane } from './types';

export type Habit = 'anchor' | 'column-bluffer' | 'stubborn';

export interface Policy {
  id: string;
  name: string;
  /** Open or raise only when the bid is at least this likely to be true. */
  target: number;
  /** Positive values call sooner. */
  callBias: number;
  /** Chance of raising past what the odds support. */
  bluff: number;
  /** Move a boat out of the lane before calling, to make the bid false. */
  moveOut: boolean;
  /** Chance of taking a second move (and heat) when it helps. */
  heatAppetite: number;
  /** Ping when the odds are close. */
  pingWhenUnsure: boolean;
  /** Learn from past verdicts about where rival boats sit. */
  reads: boolean;
  habit?: Habit;
}

export const POLICIES: Record<string, Policy> = {
  clerk: { id: 'clerk', name: 'The Clerk', target: 0.62, callBias: 0, bluff: 0.04, moveOut: false, heatAppetite: 0.05, pingWhenUnsure: true, reads: true },
  fence: { id: 'fence', name: 'The Fence', target: 0.45, callBias: -0.08, bluff: 0.3, moveOut: true, heatAppetite: 0.35, pingWhenUnsure: false, reads: true },
  colonel: { id: 'colonel', name: 'The Colonel', target: 0.55, callBias: 0.12, bluff: 0.12, moveOut: true, heatAppetite: 0.15, pingWhenUnsure: true, reads: true },
  runner: { id: 'runner', name: 'The Runner', target: 0.5, callBias: 0.02, bluff: 0.18, moveOut: true, heatAppetite: 0.25, pingWhenUnsure: true, reads: true },
  captain: { id: 'captain', name: 'Patrol captain', target: 0.55, callBias: 0.04, bluff: 0.1, moveOut: false, heatAppetite: 0.1, pingWhenUnsure: false, reads: false },
  simple: { id: 'simple', name: 'Simple', target: 0.55, callBias: 0, bluff: 0.1, moveOut: false, heatAppetite: 0, pingWhenUnsure: false, reads: false },
};

export interface BotView {
  seat: number;
  round: number;
  bid: Table['bid'];
  settings: Table['settings'];
  own: { id: number; cls: BoatClass; pos: Cell; grounded: boolean; heat: number }[];
  rivals: { seat: number; team: number; alive: number; fleet: BoatClass[]; out: boolean }[];
  team: number;
  canCall: boolean;
  pingAvailable: boolean;
  maxQ: number;
  pendingSurrender: boolean;
  events: GameEvent[]; // visible to this seat only
  toActAfter: number;
}

export function botView(t: Table, seat: number): BotView {
  const s = t.seats[seat];
  return {
    seat,
    round: t.round,
    bid: t.bid ? { ...t.bid } : null,
    settings: t.settings,
    own: aliveBoats(s).map((b) => ({ id: b.id, cls: b.cls, pos: { ...b.pos }, grounded: b.grounded, heat: b.heat })),
    rivals: t.seats.filter((r) => r.id !== seat).map((r) => ({ seat: r.id, team: r.team, alive: aliveBoats(r).length, fleet: [...r.fleet], out: r.out })),
    team: s.team,
    canCall: canCall(t, seat),
    pingAvailable: pingAvailable(t, seat),
    // If this seat still owes a boat, the chart will hold one fewer when it acts.
    maxQ: s.pendingSurrender
      ? (() => {
          const c = structuredClone(t);
          const live = c.seats[seat].boats.filter((b) => b.alive);
          if (live.length) live[live.length - 1].alive = false;
          return maxQuantity(c);
        })()
      : maxQuantity(t),
    pendingSurrender: s.pendingSurrender,
    events: t.events.filter((e) => !e.to || e.to.includes(seat)),
    toActAfter: nextAlive(t, seat),
  };
}

const hullOf = (c: BoatClass) => CLASS_INFO[c].hull;

// ---------------------------------------------------------------- reading a human across a table
// Bosses watch how a human plays and adapt. Everything they use is public (bids, calls, verdicts), so a replay of
// the table re-derives the same reads and the audit still holds.

export interface PlayerRead {
  seat: number;
  turns: number;
  calls: number;
  bids: number;
  swept: number;
  lies: number;
  lane: number | null;
  laneShare: number;
}

export function readPlayer(events: GameEvent[], seat: number): PlayerRead {
  let calls = 0;
  let swept = 0;
  let lies = 0;
  const lanes = Array(8).fill(0);
  let bids = 0;
  for (const e of events) {
    if (e.type === 'bid' && e.seat === seat) {
      bids++;
      lanes[e.lane]++;
    } else if (e.type === 'call' && e.seat === seat) calls++;
    else if (e.type === 'verdict' && e.bid.seat === seat) {
      swept++;
      if (!e.pass) lies++;
    }
  }
  const top = Math.max(...lanes);
  return { seat, turns: bids + calls, calls, bids, swept, lies, lane: bids ? lanes.indexOf(top) : null, laneShare: bids ? top / bids : 0 };
}

export type LearnedKey = 'liar' | 'honest' | 'timid' | 'trigger' | 'lane';
/** What a reading boss has learned about a player so far, in order of how sure it is. */
export function learned(r: PlayerRead): { key: LearnedKey; lane?: number }[] {
  const out: { key: LearnedKey; lane?: number }[] = [];
  // at least three pieces of evidence before a boss claims to know you
  if (r.swept >= 3 && r.lies / r.swept >= 0.6) out.push({ key: 'liar' });
  if (r.swept >= 3 && r.lies === 0) out.push({ key: 'honest' });
  if (r.turns >= 6 && r.calls / r.turns <= 0.12) out.push({ key: 'timid' });
  if (r.turns >= 6 && r.calls / r.turns >= 0.45) out.push({ key: 'trigger' });
  if (r.bids >= 4 && r.laneShare * r.bids >= 3 && r.laneShare >= 0.5 && r.lane !== null) out.push({ key: 'lane', lane: r.lane });
  return out;
}

/** Per rival, the chance that each of its boats sits in a lane, from what this seat has seen. */
function laneBeliefs(v: BotView, policy: Policy): Map<number, number[]> {
  const beliefs = new Map<number, number[]>();
  for (const r of v.rivals) beliefs.set(r.seat, Array(8).fill(0.25));
  // Known positions: signals from a partner and patrol sightings this round.
  // Ping answers this round: a count for one rival in one lane.
  for (const e of v.events) {
    if (e.round !== v.round) continue;
    if (e.type === 'pingAnswer' && e.seat === v.seat) {
      const r = v.rivals.find((x) => x.seat === e.target);
      if (r && r.alive > 0) {
        const p = Math.min(0.97, Math.max(0.03, e.count / r.alive));
        const b = beliefs.get(e.target)!;
        b[e.lane] = p;
      }
    }
  }
  if (!policy.reads) return beliefs;
  // Verdicts from the last round: a pass means rivals had more in that lane than chance.
  const last = [...v.events].reverse().find((e) => e.type === 'verdict' && e.round === v.round - 1) as
    | Extract<GameEvent, { type: 'verdict' }>
    | undefined;
  if (last) {
    const own = v.own.filter((b) => inLane(b.pos, last.bid.lane)).reduce((n, b) => n + hullOf(b.cls), 0);
    const rivalHulls = v.rivals.filter((r) => !r.out).reduce((n, r) => n + avgHull(r.fleet) * r.alive, 0);
    if (rivalHulls > 0) {
      const needed = Math.max(0, last.bid.q - own);
      const implied = last.pass ? Math.max(0.25, Math.min(0.8, needed / rivalHulls)) : Math.min(0.25, Math.max(0.05, (needed - 1) / rivalHulls));
      // Boats move a step at a time, so the clue fades: blend toward chance.
      const p = 0.25 + (implied - 0.25) * 0.6;
      for (const r of v.rivals) beliefs.get(r.seat)![last.bid.lane] = p;
    }
  }
  return beliefs;
}

const avgHull = (fleet: BoatClass[]) => fleet.reduce((n, c) => n + hullOf(c), 0) / Math.max(1, fleet.length);

/** Probability that the lane holds at least q hulls, given own boats and beliefs about rivals. */
export function probAtLeast(v: BotView, q: number, lane: number, beliefs: Map<number, number[]>, ownShift = 0): number {
  const own = v.own.filter((b) => inLane(b.pos, lane)).reduce((n, b) => n + hullOf(b.cls), 0) + ownShift;
  let dist = [1];
  for (const r of v.rivals) {
    if (r.out || r.alive === 0) continue;
    const p = beliefs.get(r.seat)![lane];
    const weights: Record<number, number> = {};
    for (const c of r.fleet) weights[hullOf(c)] = (weights[hullOf(c)] ?? 0) + 1 / r.fleet.length;
    for (let k = 0; k < r.alive; k++) {
      const next = Array(dist.length + 2).fill(0);
      dist.forEach((pr, s) => {
        next[s] += pr * (1 - p);
        for (const [w, pw] of Object.entries(weights)) next[s + Number(w)] += pr * p * pw;
      });
      dist = next;
    }
  }
  const need = q - own;
  if (need <= 0) return 1;
  return dist.slice(need).reduce((a, b) => a + b, 0);
}

function stepDir(from: Cell, to: Cell): Dir {
  if (to.r < from.r) return 1;
  if (to.r > from.r) return 2;
  if (to.c < from.c) return 3;
  if (to.c > from.c) return 4;
  return 0;
}

/** A one-step move that takes a boat out of (or into) a lane, if one exists. */
function laneMove(v: BotView, lane: number, into: boolean, rng: Rng, exclude: number[] = []): Move | null {
  const candidates = v.own.filter((b) => !b.grounded && !exclude.includes(b.id) && hullOf(b.cls) > 0 && inLane(b.pos, lane) !== into);
  rng.shuffle(candidates);
  for (const b of candidates) {
    const options: Cell[] = [];
    if (lane < 4) {
      if (into && Math.abs(b.pos.r - lane) === 1) options.push({ r: lane, c: b.pos.c });
      if (!into) [b.pos.r - 1, b.pos.r + 1].filter((r) => r >= 0 && r <= 3).forEach((r) => options.push({ r, c: b.pos.c }));
    } else {
      const col = lane - 4;
      if (into && Math.abs(b.pos.c - col) === 1) options.push({ r: b.pos.r, c: col });
      if (!into) [b.pos.c - 1, b.pos.c + 1].filter((c) => c >= 0 && c <= 3).forEach((c) => options.push({ r: b.pos.r, c }));
    }
    if (options.length) return { boat: b.id, dirs: [stepDir(b.pos, rng.pick(options))] };
  }
  return null;
}

function wanderMove(v: BotView, rng: Rng): Move {
  const b = rng.pick(v.own);
  return { boat: b.id, dirs: [rng.pick([0, 1, 2, 3, 4] as Dir[]), rng.pick([0, 1, 2, 3, 4] as Dir[])] };
}

function surrenderChoice(v: BotView): number | undefined {
  if (!v.pendingSurrender) return undefined;
  const order: BoatClass[] = ['skiff', 'ghost', 'runner', 'freighter'];
  const sorted = [...v.own].sort((a, b) => order.indexOf(a.cls) - order.indexOf(b.cls));
  return sorted[0]?.id;
}

export interface DecideOptions {
  policy?: Policy;
  /** Fraction of a human's called bids that turned out false (the bosses read your record). */
  humanFalseRate?: number;
  humanSeat?: number;
}

/**
 * Decide this seat's turn: an optional ping followed by a bid or call.
 * Deterministic for a given table, seat and seed, so it can be audited.
 */
export function decide(t: Table, seat: number, opts: DecideOptions = {}): Action[] {
  let policy = opts.policy ?? POLICIES[t.seats[seat].policy ?? 'simple'] ?? POLICIES.simple;
  const rng = new Rng(hashSeed(`${t.seed}:${seat}:${t.events.length}:${policy.id}`));
  const v = botView(t, seat);
  const actions: Action[] = [];
  const beliefs = laneBeliefs(v, policy);
  // Reading bosses adapt to the humans at the table (public events only, so the audit replays it).
  const humanReads = new Map<number, { key: LearnedKey; lane?: number }[]>();
  if (policy.reads)
    for (const r of t.seats) if (r.kind === 'human' && r.id !== seat && !r.out) humanReads.set(r.id, learned(readPlayer(v.events, r.id)));
  for (const [h, ls] of humanReads)
    for (const l of ls) if (l.key === 'lane' && l.lane !== undefined && beliefs.has(h)) beliefs.get(h)![l.lane] = Math.max(beliefs.get(h)![l.lane], 0.42);
  const nextReads = humanReads.get(v.toActAfter) ?? [];
  if (nextReads.some((l) => l.key === 'timid')) policy = { ...policy, bluff: Math.min(0.6, policy.bluff + 0.2) };
  if (nextReads.some((l) => l.key === 'trigger')) policy = { ...policy, bluff: Math.max(0, policy.bluff - 0.08), target: policy.target + 0.05 };
  const minOpen = Math.max(1, Math.min(v.settings.openingMin, v.maxQ));

  if (v.bid && v.pingAvailable && policy.pingWhenUnsure && v.canCall) {
    const p = probAtLeast(v, v.bid.q, v.bid.lane, beliefs);
    // one question per bid: the answer to the same ping is already in view
    const asked = t.events.some((e: any) => e.type === 'pingAnswer' && e.seat === seat && e.target === v.bid!.seat && e.lane === v.bid!.lane && e.round === t.round);
    if (p > 0.3 && p < 0.7 && v.bid.seat !== seat && !asked) {
      actions.push({ type: 'ping', seat, target: v.bid.seat, lane: v.bid.lane });
      return actions; // the caller applies the ping, then asks again with the answer in view
    }
  }

  const surrender = surrenderChoice(v);
  const movable = t.settings.movement;

  // Opening bid: no move allowed.
  if (!v.bid) {
    const lanes = [...Array(8).keys()];
    let best = { q: minOpen, lane: 0, p: -1 };
    for (const lane of lanes) {
      if (policy.habit === 'column-bluffer' && lane < 4 && rng.next() < 0.5) continue;
      for (let q = minOpen; q <= v.maxQ; q++) {
        const p = probAtLeast(v, q, lane, beliefs);
        if (p >= policy.target && (q > best.q || (q === best.q && p > best.p))) best = { q, lane, p };
      }
    }
    if (best.p < 0) {
      for (const lane of lanes) {
        const p = probAtLeast(v, minOpen, lane, beliefs);
        if (p > best.p) best = { q: minOpen, lane, p };
      }
    }
    if (policy.habit === 'anchor') {
      const counts = lanes.map((l) => v.own.filter((b) => inLane(b.pos, l)).length);
      const lane = counts.indexOf(Math.max(...counts));
      best = { ...best, lane };
    }
    actions.push({ type: 'bid', seat, q: best.q, lane: best.lane, surrender });
    return actions;
  }

  const bid = v.bid;
  let pTrue = probAtLeast(v, bid.q, bid.lane, beliefs);
  // A verdict proved this lane held at least this many hulls a moment ago: boats move a step at a time, so a
  // bid at or below that count is almost certainly still true. Reading bots do not call it.
  if (policy.reads) {
    const proven = [...v.events].reverse().find((e) => e.type === 'verdict' && e.round >= v.round - 1 && e.pass && e.bid.lane === bid.lane) as
      | Extract<GameEvent, { type: 'verdict' }>
      | undefined;
    if (proven && bid.q <= proven.bid.q) pTrue = Math.max(pTrue, 0.85);
  }
  // Read the human's record: bosses call sooner on players who bluff a lot.
  let bias = policy.callBias;
  if (opts.humanSeat === bid.seat && opts.humanFalseRate !== undefined) bias += (opts.humanFalseRate - 0.35) * 0.4;
  const bidderReads = humanReads.get(bid.seat) ?? [];
  if (bidderReads.some((l) => l.key === 'liar')) bias += 0.15;
  if (bidderReads.some((l) => l.key === 'honest')) bias -= 0.12;

  // Option A: call, after moving a boat out of the lane if that helps.
  let callMove: Move | null = null;
  let pTrueAfterMove = pTrue;
  if (movable && policy.moveOut) {
    const m = laneMove(v, bid.lane, false, rng);
    if (m) {
      const b = v.own.find((x) => x.id === m.boat)!;
      const shifted = probAtLeast(v, bid.q, bid.lane, beliefs, -hullOf(b.cls));
      if (shifted < pTrue) {
        callMove = m;
        pTrueAfterMove = shifted;
      }
    }
  }

  // Option B: raise, moving a boat into the new lane if that helps.
  const raises: { q: number; lane: number; p: number; move: Move | null }[] = [];
  for (let q = bid.q; q <= Math.min(v.maxQ, bid.q + 2); q++) {
    for (let lane = 0; lane < 8; lane++) {
      if (!isHigher(q, lane, bid, minOpen)) continue;
      let p = probAtLeast(v, q, lane, beliefs);
      let move: Move | null = null;
      if (movable) {
        const m = laneMove(v, lane, true, rng);
        if (m) {
          const b = v.own.find((x) => x.id === m.boat)!;
          const shifted = probAtLeast(v, q, lane, beliefs, hullOf(b.cls));
          if (shifted > p) {
            p = shifted;
            move = m;
          }
        }
      }
      raises.push({ q, lane, p, move });
    }
  }
  raises.sort((a, b) => b.p - a.p || a.q - b.q || a.lane - b.lane);
  const bestRaise = raises[0];

  const callValue = 1 - pTrueAfterMove + bias;
  const raiseValue = bestRaise ? bestRaise.p : 0;
  const stubborn = policy.habit === 'stubborn' && bid.q < 4 && !!bestRaise;

  if (v.canCall && !stubborn && (callValue >= raiseValue || !bestRaise)) {
    const moves: Move[] = [];
    if (movable) moves.push(callMove ?? wanderMove(v, rng));
    if (movable && rng.next() < policy.heatAppetite) {
      const second = laneMove(v, bid.lane, false, rng, moves.map((m) => m.boat));
      if (second) moves.push(second);
    }
    actions.push({ type: 'call', seat, moves, surrender });
    return actions;
  }

  // Raise. Sometimes bluff one step past the odds.
  let choice = bestRaise ?? { q: bid.q + 1, lane: bid.lane, p: 0, move: null };
  if (rng.next() < policy.bluff) {
    const bluffs = raises.filter((r) => r.q === choice.q + 1 && (policy.habit !== 'column-bluffer' || r.lane >= 4));
    if (bluffs.length) choice = rng.pick(bluffs);
  }
  const moves: Move[] = [];
  if (movable) moves.push(choice.move ?? wanderMove(v, rng));
  if (movable && rng.next() < policy.heatAppetite) {
    const second = laneMove(v, choice.lane, true, rng, moves.map((m) => m.boat));
    if (second) moves.push(second);
  }
  actions.push({ type: 'bid', seat, q: choice.q, lane: choice.lane, moves, surrender });
  void v;
  return actions;
}

/** Play a bot's whole turn, including any ping, returning the new table. */
export function playBotTurn(t: Table, seat: number, apply: (t: Table, a: Action) => Table, opts: DecideOptions = {}): Table {
  let cur = t;
  for (let guard = 0; guard < 3; guard++) {
    const acts = decide(cur, seat, opts);
    for (const a of acts) cur = apply(cur, a);
    const last = acts[acts.length - 1];
    if (!last || last.type !== 'ping') return cur;
  }
  // After pings, force a decision without pinging again.
  const acts = decide(cur, seat, { ...opts, policy: { ...(opts.policy ?? POLICIES[cur.seats[seat].policy ?? 'simple']), pingWhenUnsure: false } });
  for (const a of acts) cur = apply(cur, a);
  return cur;
}

/**
 * A seat outside a call seals a side: back the bid if it is likely true, back the call if it is likely false,
 * and stay out when unsure. Uses only what that seat can see.
 */
export function decideSide(t: Table, seat: number, policy?: Policy): Side {
  const pol = policy ?? POLICIES[t.seats[seat].policy ?? 'simple'] ?? POLICIES.simple;
  if (!t.bid) return 0;
  const v = botView(t, seat);
  const p = probAtLeast(v, t.bid.q, t.bid.lane, laneBeliefs(v, pol));
  if (p >= 0.65) return 1;
  if (p <= 0.35) return 2;
  return 0;
}

/** Sides for every seat outside a call, for tests and the practice table. */
export function decideSides(t: Table, caller: number): Side[] {
  return t.seats.map((s) => (s.out || s.id === caller || s.id === t.bid?.seat ? 0 : decideSide(t, s.id)));
}
