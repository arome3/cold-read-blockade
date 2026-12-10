import { describe, expect, it } from 'vitest';
import { POLICIES, type Table, type Voyage, type VoyageOp, type VoyageTranscript, act, applyOp, createTable, createVoyage, finishTable, playBotTurn, replayVoyage, tableFor } from '../src';

const FLEET = [
  { name: 'Heron', cls: 'skiff' as const },
  { name: 'Kite', cls: 'skiff' as const },
  { name: 'Barge', cls: 'freighter' as const },
  { name: 'Swift', cls: 'runner' as const },
];

/** Play a whole voyage the way the screen does, with an engine policy standing in for the player. */
function playVoyage(opts: { seed?: number; daily?: string }, playerPolicy = 'clerk') {
  let v: Voyage = createVoyage({ ...opts, fleet: FLEET });
  const ops: VoyageOp[] = [];
  const step = (o: VoyageOp) => {
    v = applyOp(v, o);
    ops.push(o);
  };
  for (let guard = 0; guard < 200 && v.status !== 'cleared' && v.status !== 'lost'; guard++) {
    if (v.status === 'route') step({ op: 'choose', kind: (['cove', 'market'] as const).find((k) => k === 'cove' || k === 'market') && (v.step === 1 ? 'cove' : 'market') });
    else if (v.status === 'reward') step({ op: 'reward', r: v.rewardOptions[0] });
    else if (v.stop === 'boss' && !v.dealTaken[v.act]) step({ op: 'deal' });
    else if (tableFor(v, 'P')) {
      const plan = tableFor(v, 'P')!;
      let t: Table = createTable({ seats: plan.seats, settings: plan.settings, seed: plan.seed });
      const humanFalseRate = v.record.called ? v.record.false / v.record.called : undefined;
      for (let i = 0; i < 500 && t.phase === 'bidding'; i++) {
        const s = t.toAct;
        t = s === 0 ? playBotTurn(t, 0, act, { policy: POLICIES[playerPolicy] }) : playBotTurn(t, s, act, { policy: plan.policies[s], humanSeat: 0, humanFalseRate });
      }
      ops.push({ op: 'table', actions: t.actions });
      v = finishTable(v, t);
    } else step({ op: 'leave' });
  }
  const tr: VoyageTranscript = { version: 1, player: 'P', seed: v.seed, daily: opts.daily, fleet: FLEET, ops };
  return { v, tr };
}

describe('voyage transcripts', () => {
  it('a played voyage replays to the same result, for free runs and daily straits', () => {
    for (const o of [{ seed: 11 }, { seed: 12 }, { seed: 13 }, { daily: '2026-12-06' }]) {
      const { v, tr } = playVoyage(o);
      expect(['cleared', 'lost']).toContain(v.status);
      const r = replayVoyage(JSON.parse(JSON.stringify(tr)));
      expect(r.problems).toEqual([]);
      expect(r.voyage.crates).toBe(v.crates);
      expect(r.voyage.status).toBe(v.status);
      expect(r.tables).toBe(v.tablesPlayed);
    }
  });

  it('catches a forged bot move, an illegal step, an unfinished run and a daily seed that is not the day', () => {
    const { tr } = playVoyage({ seed: 21 });
    const forged = structuredClone(tr);
    const t = forged.ops.find((o) => o.op === 'table') as Extract<VoyageOp, { op: 'table' }>;
    const i = t.actions.findIndex((a) => a.seat !== 0 && a.type === 'bid');
    if (i >= 0) {
      const a: any = t.actions[i];
      t.actions[i] = { ...a, q: Math.min(a.q + 1, 12) };
      expect(replayVoyage(forged).ok).toBe(false);
    }
    const illegal = structuredClone(tr);
    illegal.ops.splice(1, 0, { op: 'harbour', boat: 'Heron' });
    expect(replayVoyage(illegal).ok).toBe(false);
    const short = structuredClone(tr);
    short.ops = short.ops.slice(0, 2);
    expect(replayVoyage(short).problems).toContain('the run is not over');
    const { tr: daily } = playVoyage({ daily: '2026-12-06' });
    expect(replayVoyage({ ...daily, seed: daily.seed + 1 }).problems).toContain('the seed does not match the day');
  });
});
