// The voyage: twelve stops in three acts. Pure state transitions, so the same code runs in
// the prototype, the simulation and (as reference) beside the Voyage contract.

import { ACTS, DEALS, ENDINGS, PAGES } from './content';
import { Habit, POLICIES, Policy } from './bots';
import { Rng, hashSeed } from './rng';
import { SeatResult, createTable, results } from './rules';
import { BoatClass, SeatSpec, Settings, Table, Trait } from './types';

export type StopKind = 'patrol' | 'informant' | 'cove' | 'market' | 'harbour' | 'boss';

export interface VoyageBoat {
  name: string;
  cls: BoatClass;
  trait?: Trait;
  alive: boolean;
  quietNext?: boolean; // a heat sink for the next table
}

/** Voyage economy. Tuned by simulation; see tools/sim. */
export interface Economy {
  /** Crates lost per lost sweep at a patrol or boss table. */
  crateLossPerSweep: number;
  /** If true, seized boats are gone for the run only when you are knocked out of a table. */
  boatsLostOnlyOnKnockout: boolean;
  /** Crates gained for winning a patrol table. */
  patrolBonus: number;
  /** Crates gained for beating a boss. */
  bossBonus: number;
  /** Fewest boats you can sail with before the run ends. */
  minFleet: number;
}

export const ECONOMY_SPEC: Economy = { crateLossPerSweep: 1, boatsLostOnlyOnKnockout: false, patrolBonus: 0, bossBonus: 2, minFleet: 2 };
export const ECONOMY_DEFAULT: Economy = { crateLossPerSweep: 1, boatsLostOnlyOnKnockout: true, patrolBonus: 1, bossBonus: 2, minFleet: 2 };

export interface Voyage {
  seed: number;
  economy: Economy;
  daily?: string;
  crates: number;
  fleet: VoyageBoat[];
  act: number; // 0..2
  step: number; // 0 patrol, 1 first fork, 2 second fork, 3 boss
  stop: StopKind | null; // chosen stop for the current step
  status: 'route' | 'stop' | 'reward' | 'cleared' | 'lost';
  pingTokens: number;
  freeRefits: number;
  habits: Habit[]; // drawn by seed, one per boss
  known: boolean[]; // habits learned at informants or deals
  record: { called: number; false: number };
  lossesInRow: number;
  freeInformant: boolean;
  pages: number[];
  dealTaken: boolean[];
  rewardOptions: Reward[];
  log: string[];
  tablesPlayed: number;
}

export type Reward = 'crate' | 'ping' | 'heat-sink' | 'refit' | 'trait';

export const ROUTE: StopKind[][] = [['patrol'], ['informant', 'cove'], ['market', 'harbour'], ['boss']];

const HABITS: Habit[] = ['anchor', 'column-bluffer', 'stubborn'];

export function createVoyage(opts: { seed?: number; daily?: string; fleet: { name: string; cls: BoatClass }[]; economy?: Partial<Economy> }): Voyage {
  const seed = opts.daily ? hashSeed(`daily:${opts.daily}`) : (opts.seed ?? 1);
  const rng = new Rng(seed);
  return {
    seed,
    economy: { ...ECONOMY_DEFAULT, ...opts.economy },
    daily: opts.daily,
    crates: 5,
    fleet: opts.fleet.map((f) => ({ ...f, alive: true })),
    act: 0,
    step: 0,
    stop: 'patrol',
    status: 'stop',
    pingTokens: 0,
    freeRefits: 0,
    habits: [rng.pick(HABITS), rng.pick(HABITS), rng.pick(HABITS)],
    known: [false, false, false],
    record: { called: 0, false: 0 },
    lossesInRow: 0,
    freeInformant: false,
    pages: [],
    dealTaken: [false, false, false],
    rewardOptions: [],
    log: [],
    tablesPlayed: 0,
  };
}

export const aliveFleet = (v: Voyage) => v.fleet.filter((b) => b.alive);

export function options(v: Voyage): StopKind[] {
  return ROUTE[v.step];
}

export function chooseStop(v: Voyage, kind: StopKind): Voyage {
  if (v.status !== 'route') throw new Error('Not at a fork');
  if (!ROUTE[v.step].includes(kind)) throw new Error('Not on this route');
  return { ...v, stop: kind, status: 'stop' };
}

function actRule(act: number): Partial<Settings> {
  if (act === 1) return { openingMin: 3, reefs: 2 };
  if (act === 2) return { strikes: 1, heatLimit: 2 };
  return {};
}

const BOSS_FLEETS: Record<string, { name: string; cls: BoatClass }[]> = {
  clerk: [
    { name: 'Ledger', cls: 'skiff' },
    { name: 'Tally', cls: 'skiff' },
    { name: 'Margin', cls: 'skiff' },
    { name: 'Receipt', cls: 'skiff' },
  ],
  fence: [
    { name: 'Quickfinger', cls: 'runner' },
    { name: 'Nobody', cls: 'ghost' },
    { name: 'Velvet', cls: 'skiff' },
    { name: 'Pawn', cls: 'skiff' },
  ],
  colonel: [
    { name: 'Bastion', cls: 'freighter' },
    { name: 'Order', cls: 'skiff' },
    { name: 'Decree', cls: 'skiff' },
    { name: 'Curfew', cls: 'skiff' },
  ],
  runner: [
    { name: 'Debt', cls: 'runner' },
    { name: 'Excuse', cls: 'skiff' },
    { name: 'Alibi', cls: 'skiff' },
    { name: 'Spare', cls: 'skiff' },
  ],
  captain: [
    { name: 'Cutter 1', cls: 'skiff' },
    { name: 'Cutter 2', cls: 'skiff' },
    { name: 'Cutter 3', cls: 'skiff' },
    { name: 'Cutter 4', cls: 'skiff' },
  ],
};

export interface TablePlan {
  seats: SeatSpec[];
  settings: Partial<Settings>;
  seed: number;
  policies: Record<number, Policy>;
  title: string;
}

/** The table for the current stop, if it has one. Seat 0 is always the player. */
export function tableFor(v: Voyage, playerName = 'You'): TablePlan | null {
  if (v.status !== 'stop' || !v.stop || !['patrol', 'cove', 'boss'].includes(v.stop)) return null;
  const alive = aliveFleet(v);
  const missing = Math.max(0, 4 - alive.length);
  const settings: Partial<Settings> = { ...actRule(v.act), boatsPerSeat: 4 };
  const playerFleet = alive.map((b) => ({ name: b.name, cls: b.cls, trait: b.trait ?? (b.quietNext ? ('quiet' as Trait) : undefined) }));
  const player: SeatSpec = {
    name: playerName,
    kind: 'human',
    fleet: playerFleet,
    mods: { extraPings: v.pingTokens + missing },
  };
  // A short fleet still sails: the engine tops up empty slots, so mark them lost at once.
  settings.boatsPerSeat = Math.max(2, alive.length);
  const runnerPolicy: Policy = { ...POLICIES.runner };
  const seats: SeatSpec[] = [player];
  const policies: Record<number, Policy> = {};
  let title = '';
  if (v.stop === 'boss') {
    const bossId = ACTS[v.act].boss;
    const policy: Policy = { ...POLICIES[bossId], habit: v.habits[v.act] };
    const mods = bossId === 'fence' ? { freeExtraMove: true } : bossId === 'colonel' ? { pingEveryRound: true, extraPings: v.dealTaken[2] ? 1 : 0 } : {};
    seats.push({ name: 'The Runner', kind: 'bot', fleet: BOSS_FLEETS.runner.slice(0, 4), policy: 'runner' });
    seats.push({ name: ACTS[v.act].bossName, kind: 'bot', fleet: BOSS_FLEETS[bossId], policy: bossId, mods });
    policies[1] = runnerPolicy;
    policies[2] = policy;
    if (v.act === 0 && v.dealTaken[0]) player.mods = { ...player.mods, extraPings: (player.mods?.extraPings ?? 0) + 1 };
    title = `${ACTS[v.act].bossName} · ${ACTS[v.act].name}`;
  } else if (v.stop === 'cove') {
    Object.assign(settings, { coves: 3, maxRounds: 3, seizeOnLoss: false });
    seats.push({ name: 'The Runner', kind: 'bot', fleet: BOSS_FLEETS.runner, policy: 'runner' });
    policies[1] = runnerPolicy;
    title = `Smugglers' cove · ${ACTS[v.act].name}`;
  } else {
    seats.push({ name: 'The Runner', kind: 'bot', fleet: BOSS_FLEETS.runner, policy: 'runner' });
    seats.push({ name: 'Patrol captain', kind: 'bot', fleet: BOSS_FLEETS.captain, policy: 'captain' });
    policies[1] = runnerPolicy;
    policies[2] = { ...POLICIES.captain };
    title = `Patrol table · ${ACTS[v.act].name}`;
  }
  // Every seat at a table sails the same number of boats.
  for (const s of seats) s.fleet = s.fleet.slice(0, settings.boatsPerSeat);
  return { seats, settings, seed: hashSeed(`${v.seed}:${v.act}:${v.step}:${v.tablesPlayed}`), policies, title };
}

export function startTable(v: Voyage, playerName = 'You'): { table: Table; plan: TablePlan } | null {
  const plan = tableFor(v, playerName);
  if (!plan) return null;
  return { table: createTable({ seats: plan.seats, settings: plan.settings, seed: plan.seed }), plan };
}

function drawRewards(v: Voyage, boss: boolean): Reward[] {
  const rng = new Rng(hashSeed(`${v.seed}:reward:${v.act}:${v.step}:${v.tablesPlayed}`));
  const pool: Reward[] = ['crate', 'ping', 'heat-sink', 'refit'];
  const picks = rng.shuffle([...pool]).slice(0, boss ? 2 : 3);
  if (boss) picks.unshift('trait');
  return picks;
}

/** Fold a finished table into the voyage. */
export function finishTable(v: Voyage, table: Table): Voyage {
  const res: SeatResult = results(table)[0];
  const n: Voyage = structuredClone(v);
  n.tablesPlayed += 1;
  // Player's called bids: how often they were false (the bosses read this record).
  for (const e of table.events) if (e.type === 'verdict' && e.bid.seat === 0) {
    n.record.called += 1;
    if (!e.pass) n.record.false += 1;
  }
  // Seized boats are gone for the run (or only the last one, when you are knocked out).
  const lostForRun = n.economy.boatsLostOnlyOnKnockout ? (res.out ? res.boatsLost.slice(-1) : []) : res.boatsLost;
  for (const name of lostForRun) {
    const b = n.fleet.find((x) => x.alive && x.name === name);
    if (b) b.alive = false;
  }
  for (const b of n.fleet) b.quietNext = false;
  // Finds: each is a crate, and a page while pages remain.
  for (let i = 0; i < res.finds; i++) {
    n.crates += 1;
    if (n.pages.length < PAGES.length) n.pages.push(n.pages.length);
  }
  if (n.stop === 'cove') {
    n.log.push(`Cove: ${res.finds} found.`);
    return advance(n);
  }
  n.crates -= table.settings.seizeOnLoss ? res.lostSweeps * n.economy.crateLossPerSweep : 0;
  if (res.won) {
    n.lossesInRow = 0;
    n.crates += n.stop === 'boss' ? n.economy.bossBonus : n.economy.patrolBonus;
    n.log.push(`${n.stop === 'boss' ? ACTS[n.act].bossName : 'Patrol'}: won, ${res.lostSweeps} sweep(s) lost.`);
    if (lostRun(n)) return n;
    n.rewardOptions = drawRewards(n, n.stop === 'boss');
    n.status = 'reward';
    return n;
  }
  n.lossesInRow += 1;
  if (n.lossesInRow >= 2) n.freeInformant = true;
  n.log.push(`${n.stop === 'boss' ? ACTS[n.act].bossName : 'Patrol'}: lost. Retry while crates remain.`);
  lostRun(n);
  return n; // same stop; retry
}

function lostRun(n: Voyage): boolean {
  if (n.crates <= 0 || aliveFleet(n).length < n.economy.minFleet) {
    n.status = 'lost';
    n.log.push(ENDINGS.lost);
    return true;
  }
  return false;
}

export function pickReward(v: Voyage, r: Reward, boatName?: string): Voyage {
  if (v.status !== 'reward' || !v.rewardOptions.includes(r)) throw new Error('No such reward');
  const n: Voyage = structuredClone(v);
  if (r === 'crate') n.crates += 1;
  if (r === 'ping') n.pingTokens += 1;
  if (r === 'heat-sink') {
    const b = aliveFleet(n).find((x) => !x.trait && (!boatName || x.name === boatName)) ?? aliveFleet(n)[0];
    if (b) b.quietNext = true;
  }
  if (r === 'refit' || r === 'trait') {
    const b = aliveFleet(n).find((x) => x.name === boatName) ?? aliveFleet(n)[0];
    if (b && r === 'trait' && !b.trait) b.trait = (['quiet', 'sharp-eyed', 'lucky'] as Trait[])[n.act % 3];
    if (r === 'refit') n.freeRefits += 1; // spent at the next market
  }
  n.rewardOptions = [];
  return advance(n);
}

function advance(n: Voyage): Voyage {
  if (n.step === 3) {
    if (n.act === 2) {
      n.status = 'cleared';
      n.log.push(n.crates >= 10 ? ENDINGS.rich : n.crates >= 6 ? ENDINGS.middling : ENDINGS.thin);
      return n;
    }
    n.act += 1;
    n.step = 0;
    n.stop = 'patrol';
    n.status = 'stop';
    return n;
  }
  n.step += 1;
  if (ROUTE[n.step].length === 1) {
    n.stop = ROUTE[n.step][0];
    n.status = 'stop';
  } else {
    n.stop = null;
    n.status = 'route';
  }
  return n;
}

/** Leave a non-table stop (informant, market, harbour), or decline a boss deal. */
export function leaveStop(v: Voyage): Voyage {
  if (v.status !== 'stop' || !v.stop || ['patrol', 'cove', 'boss'].includes(v.stop)) throw new Error('Nothing to leave');
  return advance(structuredClone(v));
}

// ---- Stop actions ----

export function informant(v: Voyage, choice: 'habit' | 'ping'): Voyage {
  if (v.stop !== 'informant') throw new Error('Not at an informant');
  const n: Voyage = structuredClone(v);
  const cost = n.freeInformant ? 0 : 1;
  if (n.crates < cost + 1) throw new Error('Not enough crates');
  n.crates -= cost;
  n.freeInformant = false;
  if (choice === 'habit') n.known[n.act] = true;
  else n.pingTokens += 1;
  return advance(n);
}

export function marketBuy(v: Voyage, item: 'replace' | 'refit' | 'cool', boatName?: string, cls?: BoatClass): Voyage {
  if (v.stop !== 'market') throw new Error('Not at a market');
  const n: Voyage = structuredClone(v);
  const free = item === 'refit' && n.freeRefits > 0;
  const cost = item === 'replace' ? 2 : free ? 0 : 1;
  if (cost > 0 && n.crates <= cost) throw new Error('Not enough crates');
  if (free) n.freeRefits -= 1;
  if (item === 'replace') {
    const lost = n.fleet.find((b) => !b.alive);
    if (!lost) throw new Error('No boat to replace');
    lost.alive = true;
    lost.trait = undefined;
    lost.cls = 'skiff';
    lost.name = `${lost.name} II`;
  }
  if (item === 'refit') {
    const b = aliveFleet(n).find((x) => x.name === boatName);
    if (!b || !cls) throw new Error('Choose a boat and a class');
    const others = aliveFleet(n).filter((x) => x !== b).map((x) => x.cls);
    if (cls !== 'skiff' && others.includes(cls)) throw new Error(`Only one ${cls} per fleet`);
    b.cls = cls;
  }
  if (item === 'cool') {
    const b = aliveFleet(n).find((x) => x.name === boatName) ?? aliveFleet(n)[0];
    b.quietNext = true;
  }
  n.crates -= cost;
  return n; // a market allows several purchases; leaveStop moves on
}

export function harbourRansom(v: Voyage, boatName: string): Voyage {
  if (v.stop !== 'harbour') throw new Error('Not at a harbour');
  const n: Voyage = structuredClone(v);
  const b = n.fleet.find((x) => !x.alive && x.name === boatName);
  if (!b) throw new Error('No such seized boat');
  if (n.crates <= 2) throw new Error('Not enough crates');
  b.alive = true;
  n.crates -= 2;
  return n;
}

export function deal(v: Voyage) {
  return DEALS[v.act];
}

export function takeDeal(v: Voyage): Voyage {
  if (v.stop !== 'boss') throw new Error('No deal here');
  const n: Voyage = structuredClone(v);
  const d = DEALS[n.act];
  if (n.crates <= d.cost) throw new Error('Not enough crates');
  n.crates -= d.cost;
  n.dealTaken[n.act] = true;
  if (d.boss === 'colonel') n.known[2] = true;
  if (d.boss === 'fence') {
    n.log.push('Paid the Fence for passage.');
    return advance(n);
  }
  return n;
}

export const habitText: Record<Habit, string> = {
  anchor: 'Opens on the lane where most of their own boats sit.',
  'column-bluffer': 'Bluffs mostly on columns, rarely on rows.',
  stubborn: 'Will not call a bid below four; raises instead.',
};
