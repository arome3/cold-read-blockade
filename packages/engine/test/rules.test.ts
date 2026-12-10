import { describe, expect, it } from 'vitest';
import {
  Action,
  RuleError,
  SeatSpec,
  Table,
  act,
  audit,
  createTable,
  isHigher,
  laneCount,
  playBotTurn,
  results,
  visibleEvents,
} from '../src';

const skiffs = (p: string): SeatSpec['fleet'] => [1, 2, 3, 4].map((i) => ({ name: `${p}${i}`, cls: 'skiff' as const }));
const seats3 = (): SeatSpec[] => [
  { name: 'A', kind: 'human', fleet: skiffs('a') },
  { name: 'B', kind: 'human', fleet: skiffs('b') },
  { name: 'C', kind: 'human', fleet: skiffs('c') },
];

/** Put boats where a test needs them. Tests only; the game never does this. */
function place(t: Table, seat: number, cells: [number, number][]) {
  const n = structuredClone(t);
  cells.forEach(([r, c], i) => {
    n.seats[seat].boats[i].pos = { r, c };
    n.seats[seat].boats[i].track = [{ r, c }];
  });
  return n;
}

function fresh(settings = {}) {
  let t = createTable({ seats: seats3(), settings: { coves: 0, reefs: 0, ...settings }, seed: 7 });
  t = place(t, 0, [[0, 0], [0, 1], [1, 0], [3, 3]]);
  t = place(t, 1, [[0, 2], [2, 2], [2, 3], [3, 0]]);
  t = place(t, 2, [[0, 3], [1, 1], [3, 1], [3, 2]]);
  return t;
}

describe('bidding', () => {
  it('orders bids by quantity, then lane A..D, 1..4', () => {
    expect(isHigher(2, 0, null, 2)).toBe(true);
    expect(isHigher(1, 7, null, 2)).toBe(false);
    const prev = { q: 3, lane: 2, seat: 0 };
    expect(isHigher(3, 3, prev, 2)).toBe(true);
    expect(isHigher(3, 2, prev, 2)).toBe(false);
    expect(isHigher(4, 0, prev, 2)).toBe(true);
  });

  it('rejects an opening below the minimum and out-of-turn play', () => {
    const t = fresh();
    expect(() => act(t, { type: 'bid', seat: 0, q: 1, lane: 0 })).toThrow(RuleError);
    expect(() => act(t, { type: 'bid', seat: 1, q: 2, lane: 0 })).toThrow(RuleError);
  });

  it('refuses a move on the opening bid', () => {
    const t = fresh();
    expect(() => act(t, { type: 'bid', seat: 0, q: 2, lane: 0, moves: [{ boat: 0, dirs: [2] }] })).toThrow(/opening/);
  });

  it('refuses a quantity above every hull that could be on the chart', () => {
    const t = fresh();
    expect(() => act(t, { type: 'bid', seat: 0, q: 13, lane: 0 })).toThrow(RuleError);
  });
});

describe('sweeps', () => {
  it('counts hulls across all seats and seizes from the caller on a pass', () => {
    let t = fresh();
    expect(laneCount(t, 0)).toBe(4); // row A: a1, a2, b1, c1
    t = act(t, { type: 'bid', seat: 0, q: 4, lane: 0 });
    t = act(t, { type: 'call', seat: 1 });
    const v = t.events.find((e) => e.type === 'verdict')!;
    expect(v.type === 'verdict' && v.pass).toBe(true);
    expect(t.seats[1].strikes).toBe(1);
    expect(t.seats[1].pendingSurrender).toBe(true);
    expect(t.opener).toBe(1);
    expect(t.sealedCounts).toEqual([4]);
  });

  it('seizes from the bidder when the bid was false', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 5, lane: 0 });
    t = act(t, { type: 'call', seat: 1 });
    expect(t.seats[0].strikes).toBe(1);
    expect(t.toAct).toBe(0);
  });

  it('weights hulls by class: freighter 2, ghost 0', () => {
    let t = createTable({
      seats: [
        { name: 'A', kind: 'human', fleet: [{ name: 'F', cls: 'freighter' }, { name: 'G', cls: 'ghost' }, { name: 's1', cls: 'skiff' }, { name: 's2', cls: 'skiff' }] },
        { name: 'B', kind: 'human', fleet: skiffs('b') },
      ],
      settings: { coves: 0, reefs: 0 },
      seed: 3,
    });
    // Put the freighter and the ghost in row A, everything else in row D.
    t = structuredClone(t);
    for (const b of t.seats[0].boats) b.pos = b.cls === 'freighter' || b.cls === 'ghost' ? { r: 0, c: 0 } : { r: 3, c: 3 };
    for (const b of t.seats[1].boats) b.pos = { r: 3, c: 0 };
    expect(laneCount(t, 0)).toBe(2);
  });

  it('applies the caller move before judging', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 4, lane: 0 });
    // B moves b1 out of row A, then calls: only 3 remain.
    t = act(t, { type: 'call', seat: 1, moves: [{ boat: 0, dirs: [2] }] });
    const v = t.events.find((e) => e.type === 'verdict')!;
    expect(v.type === 'verdict' && v.pass).toBe(false);
    expect(t.seats[0].strikes).toBe(1);
  });

  it('eliminates on the second lost sweep and ends with the last fleet', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 6, lane: 0 });
    t = act(t, { type: 'call', seat: 1 });
    t = act(t, { type: 'bid', seat: 0, q: 6, lane: 0, surrender: 3 });
    expect(t.seats[0].boats[3].alive).toBe(false);
    t = act(t, { type: 'call', seat: 1 });
    expect(t.seats[0].out).toBe(true);
    expect(t.phase).toBe('bidding');
    expect(t.toAct).toBe(1);
  });

  it('keeps the count sealed: public events never carry it', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 3, lane: 0 });
    t = act(t, { type: 'call', seat: 1 });
    for (const s of [0, 1, 2]) for (const e of visibleEvents(t, s)) expect(JSON.stringify(e)).not.toMatch(/count/);
  });
});

describe('movement', () => {
  it('clamps at the chart edge', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 3, lane: 0, moves: [{ boat: 0, dirs: [1] }] });
    expect(t.seats[1].boats[0].pos).toEqual({ r: 0, c: 2 });
  });

  it('gives a Runner two steps and everyone else one', () => {
    let t = createTable({
      seats: [
        { name: 'A', kind: 'human', fleet: [{ name: 'R', cls: 'runner' }, ...skiffs('a').slice(0, 3)] },
        { name: 'B', kind: 'human', fleet: skiffs('b') },
      ],
      settings: { coves: 0, reefs: 0 },
      seed: 11,
      opener: 1,
    });
    t = structuredClone(t);
    for (const b of t.seats[0].boats) b.pos = { r: 0, c: 0 };
    const runner = t.seats[0].boats.findIndex((b) => b.cls === 'runner');
    const skiff = t.seats[0].boats.findIndex((b) => b.cls === 'skiff');
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 1, moves: [{ boat: runner, dirs: [2, 2] }, { boat: skiff, dirs: [4, 4] }] });
    expect(t.seats[0].boats[runner].pos).toEqual({ r: 2, c: 0 });
    expect(t.seats[0].boats[skiff].pos).toEqual({ r: 0, c: 1 });
  });

  it('treats an out-of-range or zero direction as staying put', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 3, lane: 0, moves: [{ boat: 1, dirs: [9 as never] }] });
    expect(t.seats[1].boats[1].pos).toEqual({ r: 2, c: 2 });
    t = act(t, { type: 'bid', seat: 2, q: 4, lane: 0, moves: [{ boat: 1, dirs: [0] }] });
    expect(t.seats[2].boats[1].pos).toEqual({ r: 1, c: 1 });
  });

  it('adds heat only for the second move, and spots a boat at the limit', () => {
    let t = fresh({ heatLimit: 2 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 1, moves: [{ boat: 1, dirs: [1] }, { boat: 2, dirs: [1] }] });
    expect(t.seats[1].boats[1].heat).toBe(0);
    expect(t.seats[1].boats[2].heat).toBe(1);
    t = act(t, { type: 'bid', seat: 2, q: 2, lane: 2 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 3, moves: [{ boat: 0, dirs: [0] }] });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 4, moves: [{ boat: 1, dirs: [0] }, { boat: 2, dirs: [3] }] });
    expect(t.spotted).toEqual([{ seat: 1, boat: 2 }]);
    t = act(t, { type: 'call', seat: 2 });
    const spotted = t.events.find((e) => e.type === 'spotted');
    expect(spotted && spotted.type === 'spotted' && !spotted.to).toBe(true);
  });

  it('lets the Fence take a second move with no heat once a round', () => {
    let t = createTable({ seats: [{ ...seats3()[0] }, { ...seats3()[1], mods: { freeExtraMove: true } }], settings: { coves: 0, reefs: 0 }, seed: 5 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 1, moves: [{ boat: 0, dirs: [0] }, { boat: 1, dirs: [0] }] });
    expect(t.seats[1].boats[1].heat).toBe(0);
  });
});

describe('coves and reefs', () => {
  it('lets a boat find a cove once, privately, but never a Ghost', () => {
    let t = createTable({
      seats: [
        { name: 'A', kind: 'human', fleet: [{ name: 'G', cls: 'ghost' }, ...skiffs('a').slice(0, 3)] },
        { name: 'B', kind: 'human', fleet: skiffs('b') },
      ],
      settings: { coves: 1, reefs: 0 },
      seed: 9,
      opener: 1,
    });
    t = structuredClone(t);
    t.coves[0].pos = { r: 1, c: 1 };
    const ghost = t.seats[0].boats.findIndex((b) => b.cls === 'ghost');
    const skiff = t.seats[0].boats.findIndex((b) => b.cls === 'skiff');
    t.seats[0].boats[ghost].pos = { r: 0, c: 1 };
    t.seats[0].boats[skiff].pos = { r: 2, c: 1 };
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 1, moves: [{ boat: ghost, dirs: [2] }] });
    expect(t.coves[0].claimed).toBe(false);
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 2 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 3, moves: [{ boat: skiff, dirs: [1] }] });
    expect(t.coves[0].claimed).toBe(true);
    expect(t.seats[0].finds).toBe(1);
    const find = t.events.find((e) => e.type === 'find')!;
    expect(find.to).toEqual([0]);
    expect(visibleEvents(t, 1).some((e) => e.type === 'find')).toBe(false);
  });

  it('grounds a boat on a reef, so its next move is ignored', () => {
    let t = fresh({ reefs: 1 });
    t = structuredClone(t);
    t.reefs[0] = { r: 1, c: 2 };
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 1, moves: [{ boat: 0, dirs: [2] }] });
    expect(t.seats[1].boats[0].grounded).toBe(true);
    t = act(t, { type: 'bid', seat: 2, q: 2, lane: 2 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 3 });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 4, moves: [{ boat: 0, dirs: [2] }] });
    expect(t.seats[1].boats[0].pos).toEqual({ r: 1, c: 2 });
    expect(t.seats[1].boats[0].grounded).toBe(false);
  });
});

describe('pings, signals, crew and timeouts', () => {
  it('answers a ping privately with a count of boats', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'ping', seat: 1, target: 2, lane: 7 });
    const ans = t.events.find((e) => e.type === 'pingAnswer')!;
    expect(ans.type === 'pingAnswer' && ans.count).toBe(1);
    expect(ans.to).toEqual([1]);
    expect(() => act(t, { type: 'ping', seat: 1, target: 2, lane: 7 })).toThrow(/No pings/);
  });

  it('forbids calling a crew partner and shares one boat by signal', () => {
    let t = createTable({
      seats: [
        { name: 'You', kind: 'human', team: 0, fleet: skiffs('y') },
        { name: 'Friend', kind: 'human', team: 0, fleet: skiffs('f') },
        { name: 'Boss', kind: 'bot', team: 1, fleet: skiffs('x') },
      ],
      settings: { crew: true, coves: 0, reefs: 0 },
      seed: 21,
    });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    expect(() => act(t, { type: 'call', seat: 1 })).toThrow(/partner/);
    t = act(t, { type: 'signal', seat: 1, boat: 2 });
    const d = t.events.find((e) => e.type === 'signalDetail')!;
    expect(d.to).toContain(0);
    expect(visibleEvents(t, 2).some((e) => e.type === 'signalDetail')).toBe(false);
  });

  it('ends a crew table when a crew member is out', () => {
    let t = createTable({
      seats: [
        { name: 'You', kind: 'human', team: 0, fleet: skiffs('y') },
        { name: 'Friend', kind: 'human', team: 0, fleet: skiffs('f') },
        { name: 'Boss', kind: 'bot', team: 1, fleet: skiffs('x') },
      ],
      settings: { crew: true, coves: 0, reefs: 0 },
      seed: 21,
    });
    t = act(t, { type: 'timeout', seat: 0 });
    expect(t.phase).toBe('finished');
    expect(t.winnerTeam).toBe(1);
  });

  it('lets anyone time out a stalled player and play goes on', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'timeout', seat: 1 });
    expect(t.seats[1].out).toBe(true);
    expect(t.toAct).toBe(2);
  });
});

describe('cove table', () => {
  it('ends after its rounds and never seizes boats', () => {
    let t = fresh({ maxRounds: 1, seizeOnLoss: false });
    t = act(t, { type: 'bid', seat: 0, q: 6, lane: 0 });
    t = act(t, { type: 'call', seat: 1 });
    expect(t.phase).toBe('finished');
    expect(t.seats[0].strikes).toBe(0);
    expect(results(t)[0].boatsLost).toEqual([]);
  });
});

describe('bots and audit', () => {
  it('plays full bot tables to the end, and the audit passes', () => {
    for (let seed = 1; seed <= 25; seed++) {
      let t = createTable({
        seats: [
          { name: 'Clerk', kind: 'bot', fleet: skiffs('c'), policy: 'clerk' },
          { name: 'Fence', kind: 'bot', fleet: [{ name: 'q', cls: 'runner' }, { name: 'n', cls: 'ghost' }, { name: 'v', cls: 'skiff' }, { name: 'p', cls: 'skiff' }], policy: 'fence', mods: { freeExtraMove: true } },
          { name: 'Colonel', kind: 'bot', fleet: [{ name: 'b', cls: 'freighter' }, ...skiffs('o').slice(0, 3)], policy: 'colonel', mods: { pingEveryRound: true } },
        ],
        seed,
      });
      for (let i = 0; i < 400 && t.phase === 'bidding'; i++) t = playBotTurn(t, t.toAct, act);
      expect(t.phase).toBe('finished');
      const a = audit(t);
      expect(a.lines.filter((l) => !l.ok)).toEqual([]);
    }
  });

  it('catches a tampered verdict in the audit', () => {
    let t = fresh();
    t = act(t, { type: 'bid', seat: 0, q: 3, lane: 0 });
    t = act(t, { type: 'call', seat: 1 });
    const forged = structuredClone(t);
    const v = forged.events.find((e) => e.type === 'verdict')!;
    if (v.type === 'verdict') v.pass = !v.pass;
    expect(audit(forged).ok).toBe(false);
  });

  it('catches a bot action its policy would not take', () => {
    let t = createTable({ seats: [{ name: 'Bot', kind: 'bot', fleet: skiffs('b'), policy: 'clerk' }, { name: 'H', kind: 'human', fleet: skiffs('h') }], seed: 4, settings: { coves: 0, reefs: 0 } });
    const odd: Action = { type: 'bid', seat: 0, q: 8, lane: 7 };
    t = act(t, odd);
    expect(audit(t).lines.some((l) => !l.ok && l.text.includes('policy'))).toBe(true);
  });
});
