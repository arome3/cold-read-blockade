// A voyage as a transcript: every choice the player made and every action at every table, enough to replay the
// whole run from its seed. Replaying checks each step against the rules and each bot action against the bot's
// policy, so a recorded result can be trusted without trusting the browser that played it.
import { type Action, type BoatClass, type Table } from './types';
import { act, createTable } from './rules';
import { POLICIES, decide } from './bots';
import {
  type Reward,
  type StopKind,
  type Voyage,
  chooseStop,
  createVoyage,
  finishTable,
  harbourRansom,
  informant,
  leaveStop,
  marketBuy,
  pickReward,
  tableFor,
  takeDeal,
} from './voyage';
import { PAGES } from './content';

export type VoyageOp =
  | { op: 'choose'; kind: StopKind }
  | { op: 'reward'; r: Reward; boat?: string }
  | { op: 'leave' }
  | { op: 'informant'; choice: 'habit' | 'ping' }
  | { op: 'market'; item: 'replace' | 'refit' | 'cool'; boat?: string; cls?: BoatClass }
  | { op: 'harbour'; boat: string }
  | { op: 'deal' }
  | { op: 'table'; actions: Action[] };

export interface VoyageTranscript {
  version: 1;
  player: string;
  seed: number;
  daily?: string;
  fleet: { name: string; cls: BoatClass }[];
  ops: VoyageOp[];
}

export const voyageStatusCode = { route: 0, stop: 0, reward: 0, cleared: 1, lost: 2 } as const;

/** One number to rank runs: clearing comes first, then crates and pages; a lost run counts how far it got. */
export function voyageScore(v: Voyage): number {
  if (v.status === 'cleared') return 1000 + v.crates * 10 + v.pages.length * 5;
  return (v.act * 4 + v.step) * 20 + v.pages.length * 5;
}

/** The DecideOptions the table screen gives the bots: they read the player's record of false bids. */
const falseRate = (v: Voyage) => (v.record.called ? v.record.false / v.record.called : undefined);

/** Apply one voyage choice (not a table). */
export function applyOp(v: Voyage, o: VoyageOp): Voyage {
  switch (o.op) {
    case 'choose': return chooseStop(v, o.kind);
    case 'reward': return pickReward(v, o.r, o.boat);
    case 'leave': return leaveStop(v);
    case 'informant': return informant(v, o.choice);
    case 'market': return marketBuy(v, o.item, o.boat, o.cls);
    case 'harbour': return harbourRansom(v, o.boat);
    case 'deal': return takeDeal(v);
    case 'table': throw new Error('a table is replayed with replayTable');
  }
}

/** Replay a table of the voyage: legal for the rules, and every bot action exactly what its policy chooses. */
export function replayTable(v: Voyage, player: string, actions: Action[]): { table: Table; problems: string[] } {
  const plan = tableFor(v, player);
  if (!plan) throw new Error('no table at this stop');
  let t = createTable({ seats: plan.seats, settings: plan.settings, seed: plan.seed });
  const problems: string[] = [];
  const humanFalseRate = falseRate(v);
  for (const a of actions) {
    if (a.seat !== 0 && t.seats[a.seat]?.kind === 'bot' && a.type !== 'timeout') {
      const policy = plan.policies[a.seat] ?? POLICIES[t.seats[a.seat].policy ?? 'simple'];
      const same = (p: typeof policy) => JSON.stringify(decide(t, a.seat, { policy: p, humanSeat: 0, humanFalseRate })[0]) === JSON.stringify(a);
      // after pings the table screen asks once more without pinging (playBotTurn)
      if (!same(policy) && !same({ ...policy, pingWhenUnsure: false })) problems.push(`table ${v.tablesPlayed + 1}: ${t.seats[a.seat].name} did not play its policy`);
    }
    t = act(t, a);
  }
  if (t.phase !== 'finished') problems.push(`table ${v.tablesPlayed + 1} did not finish`);
  return { table: t, problems };
}

export interface VoyageReplay {
  voyage: Voyage;
  ok: boolean;
  problems: string[];
  score: number;
  tables: number;
}

/** Replay a whole transcript from its seed. */
export function replayVoyage(tr: VoyageTranscript): VoyageReplay {
  const problems: string[] = [];
  let v = createVoyage({ seed: tr.daily ? undefined : tr.seed, daily: tr.daily, fleet: tr.fleet });
  if (v.seed !== tr.seed) problems.push('the seed does not match the day');
  try {
    for (const o of tr.ops) {
      if (o.op === 'table') {
        const r = replayTable(v, tr.player, o.actions);
        problems.push(...r.problems);
        v = finishTable(v, r.table);
      } else v = applyOp(v, o);
    }
  } catch (e) {
    problems.push(`illegal step: ${(e as Error).message}`);
  }
  if (v.status !== 'cleared' && v.status !== 'lost') problems.push('the run is not over');
  return { voyage: v, ok: problems.length === 0, problems, score: voyageScore(v), tables: v.tablesPlayed };
}

export const pagesTotal = PAGES.length;
