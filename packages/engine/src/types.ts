// Core types for Cold Read: Blockade.
// The engine is the single source of truth for the rules. The contracts mirror it,
// and the differential tests compare the two step by step.

export type BoatClass = 'skiff' | 'freighter' | 'ghost' | 'runner';

export const CLASS_INFO: Record<BoatClass, { hull: number; steps: number; max: number; label: string }> = {
  skiff: { hull: 1, steps: 1, max: 4, label: 'Skiff' },
  freighter: { hull: 2, steps: 1, max: 1, label: 'Freighter' },
  ghost: { hull: 0, steps: 1, max: 1, label: 'Ghost' },
  runner: { hull: 1, steps: 2, max: 1, label: 'Runner' },
};

export type Trait = 'quiet' | 'sharp-eyed' | 'lucky';

/** 0 = stay, 1 = up, 2 = down, 3 = left, 4 = right. Zero is "stay" on purpose: an
 * uninitialised encrypted input reads as zero on FHEVM v0.12+, so zero must be harmless. */
export type Dir = 0 | 1 | 2 | 3 | 4;

export interface Cell {
  r: number; // row 0..3 (A..D)
  c: number; // column 0..3 (1..4)
}

export interface Boat {
  id: number; // index within the seat; public label ("boat 2")
  name: string;
  cls: BoatClass; // hidden from rivals
  trait?: Trait;
  pos: Cell;
  heat: number;
  grounded: boolean;
  alive: boolean;
  /** Taken by the patrol. Boats merely removed when a seat is knocked out are not seized. */
  seized: boolean;
  quietUsed: boolean;
  track: Cell[]; // every position, for the replay
}

export interface SeatMods {
  /** One extra move each round that carries no heat (the Fence). */
  freeExtraMove?: boolean;
  /** One ping every round on top of the allowance (the Colonel, crew bosses). */
  pingEveryRound?: boolean;
  /** Extra pings for the whole table (comebacks, rewards). */
  extraPings?: number;
}

export interface Seat {
  id: number;
  name: string;
  kind: 'human' | 'bot';
  team: number; // seats on the same team are partners (crew mode); otherwise team = seat id
  boats: Boat[];
  fleet: BoatClass[]; // public make-up
  strikes: number;
  out: boolean;
  pingsLeft: number;
  pingUsedThisRound: boolean;
  signalsLeft: number;
  finds: number; // cove finds, settled at the end
  movesThisRound: number;
  pendingSurrender: boolean;
  /** Public heat gauge: second moves made at this table. */
  secondMoves: number;
  whispersLeft: number;
  /** Salvage earned at this table: sides, a done order and cove finds. */
  salvage: number;
  /** The secret order, dealt at the start; judged when the table ends. */
  order: Order | null;
  orderDone: boolean | null;
  mods: SeatMods;
  policy?: string; // bot policy id
}

export interface Settings {
  boatsPerSeat: number;
  openingMin: number;
  strikes: number;
  movement: boolean;
  heatLimit: number;
  coves: number;
  reefs: number;
  pingsPerSeat: number;
  signalsPerSeat: number;
  crew: boolean; // crew mode: team 0 loses if any member is out; partners may not call each other
  maxRounds: number; // 0 = no limit (smugglers' cove uses 3)
  /** Whether a lost sweep costs a boat and a strike. Off at the smugglers' cove. */
  seizeOnLoss: boolean;
  turnTimerSec: number;
  /** Seats not in a call seal a side: back the bid, back the call, or stay out. */
  sides: boolean;
  /** Each seat gets a secret order. */
  orders: boolean;
  whispersPerSeat: number;
}

/** Secret orders. `n` picks the column, lane or row where one is needed (column and row use n % 4). */
export const ORDERS = [
  'smugglers-route', // at least two hulls in column n%4
  'stay-clear', // no boat in lane n
  'keep-the-freighter', // the Freighter was never seized
  'clean-hands', // none of your bids was swept SEIZED
  'hunter', // you called a bid that was swept SEIZED
  'treasure', // one of your boats found a cove
  'quiet-water', // you never ran hot (no second moves)
  'ghost-run', // your Ghost ends in row n%4
] as const;
export interface Order {
  kind: number; // index into ORDERS
  n: number; // 0..7
}

/** Sides: 0 stay out, 1 back the bid, 2 back the call. */
export type Side = 0 | 1 | 2;

export const DEFAULT_SETTINGS: Settings = {
  boatsPerSeat: 4,
  openingMin: 2,
  strikes: 2,
  movement: true,
  heatLimit: 3,
  coves: 2,
  reefs: 1,
  pingsPerSeat: 1,
  signalsPerSeat: 2,
  crew: false,
  maxRounds: 0,
  seizeOnLoss: true,
  turnTimerSec: 90,
  sides: true,
  orders: true,
  whispersPerSeat: 2,
};

export interface Bid {
  q: number;
  lane: number; // 0..3 rows A..D, 4..7 columns 1..4
  seat: number;
}

export interface Cove {
  pos: Cell;
  claimed: boolean;
  by?: { seat: number; boat: number };
}

export interface Move {
  boat: number;
  dirs: Dir[]; // up to the boat's step allowance; extra entries are ignored
}

export type Action =
  | { type: 'bid'; seat: number; q: number; lane: number; moves?: Move[]; surrender?: number }
  | { type: 'call'; seat: number; moves?: Move[]; surrender?: number; sides?: Side[] }
  | { type: 'whisper'; seat: number; lane: number }
  | { type: 'ping'; seat: number; target: number; lane: number }
  | { type: 'signal'; seat: number; boat: number }
  | { type: 'timeout'; seat: number };

export type GameEvent = { i: number; round: number; to?: number[] } & (
  | { type: 'start'; seats: number }
  | { type: 'surrender'; seat: number; boat: number }
  | { type: 'bid'; seat: number; q: number; lane: number }
  | { type: 'moved'; seat: number; boat: number; heat: number; extra: boolean }
  | { type: 'moveDetail'; seat: number; boat: number; from: Cell; dest: Cell; grounded: boolean; wasGrounded: boolean }
  | { type: 'find'; seat: number; boat: number; pos: Cell }
  | { type: 'aground'; seat: number; boat: number; pos: Cell }
  | { type: 'call'; seat: number; bid: Bid }
  | { type: 'verdict'; bid: Bid; caller: number; pass: boolean; loser: number }
  | { type: 'spotted'; seat: number; boat: number; pos: Cell }
  | { type: 'out'; seat: number; reason: 'strikes' | 'timeout' | 'no-boats' }
  | { type: 'ping'; seat: number; target: number }
  | { type: 'pingAnswer'; seat: number; target: number; lane: number; count: number }
  | { type: 'signal'; seat: number; partner: number }
  | { type: 'signalDetail'; seat: number; boat: number; pos: Cell }
  | { type: 'sides'; sides: Side[]; correct: boolean[] }
  | { type: 'whisper'; seat: number; partner: number }
  | { type: 'whisperDetail'; seat: number; lane: number }
  | { type: 'order'; seat: number; kind: number; n: number; done: boolean }
  | { type: 'end'; winnerTeam: number | null; reason: string }
);

export interface Table {
  settings: Settings;
  seats: Seat[];
  coves: Cove[];
  reefs: Cell[];
  round: number;
  opener: number;
  toAct: number;
  bid: Bid | null;
  phase: 'bidding' | 'finished';
  events: GameEvent[];
  spotted: { seat: number; boat: number }[];
  winnerTeam: number | null;
  /** Stands for the encrypted counts: never shown during play. */
  sealedCounts: number[];
  rng: number;
  seed: number;
  /** Everything needed to rebuild the table from scratch, for the replay and audit. */
  spec: { seats: SeatSpec[]; settings: Partial<Settings>; seed: number; opener?: number; coves?: Cell[]; reefs?: Cell[] };
  actions: Action[];
}

export interface SeatSpec {
  name: string;
  kind: 'human' | 'bot';
  team?: number;
  fleet: { name: string; cls: BoatClass; trait?: Trait }[];
  mods?: SeatMods;
  policy?: string;
  /** Where the player put each boat (on chain the player places them). Random when absent. */
  placement?: Cell[];
  /** Boat i is fleet[assignment[i]]: the player's own hidden deal. A random rotation when absent. */
  assignment?: number[];
  /** The secret order; dealt at random when absent. */
  order?: Order;
}

export const LANES = ['A', 'B', 'C', 'D', '1', '2', '3', '4'] as const;
export const laneName = (lane: number) => LANES[lane] ?? '?';
export const cellName = (p: Cell) => `${LANES[p.r]}${p.c + 1}`;
export const inLane = (p: Cell, lane: number) => (lane < 4 ? p.r === lane : p.c === lane - 4);
