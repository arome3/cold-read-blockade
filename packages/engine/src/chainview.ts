// A seat's view of a table on chain, rebuilt as an engine Table so the same bots (and the client's odds) work
// against the contracts. Only public data and that seat's own decrypted values go in: rival boats are
// placeholders the bots never read (botView takes only their alive counts and public fleets).
import { BoatClass, CLASS_INFO, DEFAULT_SETTINGS, GameEvent, Seat, Settings, Table, Trait } from './types';

export const CHAIN_CLASSES: BoatClass[] = ['skiff', 'freighter', 'ghost', 'runner'];
export const CHAIN_TRAITS: (Trait | undefined)[] = [undefined, 'quiet', 'sharp-eyed', 'lucky'];

export interface ChainSeat {
  team: number;
  fleet: number[]; // class index per fleet entry
  traits: number[];
  strikes: number;
  out: boolean;
  pendingSurrender: boolean;
  alive: boolean[];
  pingsLeft: number;
  pingUsedThisRound: boolean;
  secondMoves: number;
  mods: { freeExtraMove: boolean; pingEveryRound: boolean; extraPings: number };
}

/** Public events from the table's logs, in order. */
export type ChainEvent =
  | { type: 'bid'; round: number; seat: number; q: number; lane: number }
  | { type: 'call'; round: number; seat: number; q: number; lane: number; bidder: number }
  | { type: 'verdict'; round: number; pass: boolean; caller: number; bidder: number; loser: number; q: number; lane: number }
  | { type: 'surrender'; round: number; seat: number; boat: number }
  | { type: 'out'; seat: number; reason: number }
  | { type: 'spotted'; round: number; seat: number; boat: number; row: number; col: number }
  | { type: 'ping'; round: number; seat: number; target: number }
  | { type: 'moved'; round: number; seat: number; second: boolean };

export interface ChainSnapshot {
  settings: Partial<Settings> & { seats: number };
  round: number;
  opener: number;
  toAct: number;
  phase: 'open' | 'bidding' | 'sides' | 'awaiting' | 'finished';
  bid: { q: number; lane: number; seat: number } | null;
  seats: ChainSeat[];
  events: ChainEvent[];
  /** The viewing seat's own secrets, decrypted. */
  own: {
    seat: number;
    cells: number[]; // per boat, row * 4 + column
    states: number[]; // per boat, flags | heat << 6
    assignment: number[]; // boat b is fleet[assignment[b]]
    /** Answers to this seat's pings, in order: target, lane, count. */
    pings?: { target: number; lane: number; count: number }[];
  };
  seed: number;
}

export function tableFromChain(c: ChainSnapshot): Table {
  const settings: Settings = { ...DEFAULT_SETTINGS, ...c.settings, coves: 0, reefs: 0 } as Settings;
  const seats: Seat[] = c.seats.map((cs, id) => {
    const fleet = cs.fleet.map((k) => CHAIN_CLASSES[k]);
    const mine = id === c.own.seat;
    return {
      id,
      name: `Seat ${id + 1}`,
      kind: mine ? 'bot' : 'human',
      team: cs.team,
      fleet,
      boats: [0, 1, 2, 3].map((b) => {
        const k = mine ? c.own.assignment[b] : b;
        const cell = mine ? c.own.cells[b] : 0;
        const st = mine ? c.own.states[b] : 0;
        return {
          id: b,
          name: `Boat ${b + 1}`,
          cls: fleet[k],
          trait: mine ? CHAIN_TRAITS[cs.traits[k]] : undefined,
          pos: { r: cell >> 2, c: cell & 3 },
          heat: st >> 6,
          grounded: (st & 16) !== 0,
          alive: cs.alive[b],
          seized: false,
          quietUsed: mine ? (st & 4) === 0 : false,
          track: [],
        };
      }),
      strikes: cs.strikes,
      out: cs.out,
      pingsLeft: cs.pingsLeft,
      pingUsedThisRound: cs.pingUsedThisRound,
      signalsLeft: 0,
      finds: 0,
      movesThisRound: 0,
      pendingSurrender: cs.pendingSurrender,
      secondMoves: cs.secondMoves,
      whispersLeft: 0,
      salvage: 0,
      order: null,
      orderDone: null,
      mods: cs.mods,
    };
  });

  const events: GameEvent[] = [];
  const push = (e: any) => events.push({ ...e, i: events.length });
  let pingIdx = 0;
  for (const e of c.events) {
    switch (e.type) {
      case 'bid':
        push({ type: 'bid', round: e.round, seat: e.seat, q: e.q, lane: e.lane });
        break;
      case 'call':
        push({ type: 'call', round: e.round, seat: e.seat, bid: { q: e.q, lane: e.lane, seat: e.bidder } });
        break;
      case 'verdict':
        push({ type: 'verdict', round: e.round, bid: { q: e.q, lane: e.lane, seat: e.bidder }, caller: e.caller, pass: e.pass, loser: e.loser });
        break;
      case 'surrender':
        push({ type: 'surrender', round: e.round, seat: e.seat, boat: e.boat });
        break;
      case 'out':
        push({ type: 'out', round: 0, seat: e.seat, reason: e.reason === 2 ? 'timeout' : e.reason === 1 ? 'no-boats' : 'strikes' });
        break;
      case 'spotted':
        push({ type: 'spotted', round: e.round, seat: e.seat, boat: e.boat, pos: { r: e.row - 1, c: e.col - 1 } });
        break;
      case 'ping': {
        push({ type: 'ping', round: e.round, seat: e.seat, target: e.target });
        const ans = e.seat === c.own.seat ? c.own.pings?.[pingIdx++] : undefined;
        if (ans) push({ type: 'pingAnswer', round: e.round, seat: e.seat, target: ans.target, lane: ans.lane, count: ans.count, to: [e.seat] });
        break;
      }
      case 'moved':
        push({ type: 'moved', round: e.round, seat: e.seat, boat: -1, heat: 0, extra: e.second });
        break;
    }
  }

  return {
    settings,
    seats,
    coves: [],
    reefs: [],
    round: c.round,
    opener: c.opener,
    toAct: c.toAct,
    bid: c.bid,
    phase: c.phase === 'finished' ? 'finished' : 'bidding',
    events,
    spotted: [],
    winnerTeam: null,
    sealedCounts: [],
    rng: 0,
    seed: c.seed,
    spec: { seats: [], settings: {}, seed: c.seed },
    actions: [],
  };
}

/** The hull total a seat's own boats put in a lane, for odds shown to that player. */
export function ownHullsIn(t: Table, seat: number, lane: number): number {
  return t.seats[seat].boats.filter((b) => b.alive && (lane < 4 ? b.pos.r === lane : b.pos.c === lane - 4)).reduce((n, b) => n + CLASS_INFO[b.cls].hull, 0);
}
