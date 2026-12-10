import { describe, expect, it } from 'vitest';
import { RuleError, SeatSpec, Table, act, createTable, decideSides, judgeOrder } from '../src';

const fleet = (p: string, classes: ('skiff' | 'freighter' | 'ghost' | 'runner')[]): SeatSpec['fleet'] => classes.map((cls, i) => ({ name: `${p}${i}`, cls }));
const S = (name: string, classes: ('skiff' | 'freighter' | 'ghost' | 'runner')[], extra: Partial<SeatSpec> = {}): SeatSpec => ({
  name,
  kind: 'human',
  fleet: fleet(name, classes),
  assignment: [0, 1, 2, 3],
  ...extra,
});
const at = (cells: [number, number][]) => cells.map(([r, c]) => ({ r, c }));

function table(opts: { settings?: object; coves?: { r: number; c: number }[]; reefs?: { r: number; c: number }[]; seats?: SeatSpec[] } = {}): Table {
  return createTable({
    seats: opts.seats ?? [
      S('A', ['skiff', 'ghost', 'freighter', 'skiff'], { placement: at([[0, 0], [1, 1], [2, 2], [3, 3]]), order: { kind: 6, n: 0 } }),
      S('B', ['skiff', 'skiff', 'skiff', 'skiff'], { placement: at([[0, 1], [0, 2], [0, 3], [3, 0]]), order: { kind: 1, n: 7 } }),
      S('C', ['skiff', 'skiff', 'runner', 'skiff'], { placement: at([[1, 0], [2, 0], [2, 1], [3, 1]]), order: { kind: 5, n: 0 } }),
    ],
    settings: { coves: 0, reefs: 0, ...opts.settings },
    coves: opts.coves,
    reefs: opts.reefs,
    seed: 11,
  });
}

describe('step 4 rules', () => {
  it('a second move adds heat, the Ghost never runs hot, and the gauge counts second moves', () => {
    let t = table();
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 1, moves: [{ boat: 0, dirs: [0] }, { boat: 1, dirs: [2] }] });
    expect(t.seats[1].boats[1].heat).toBe(1);
    expect(t.seats[1].secondMoves).toBe(1);
    t = act(t, { type: 'bid', seat: 2, q: 2, lane: 2 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 3, moves: [{ boat: 0, dirs: [0] }, { boat: 1, dirs: [2] }] });
    expect(t.seats[0].boats[1].heat).toBe(0); // boat 1 is the Ghost
    expect(t.seats[0].secondMoves).toBe(1);
  });

  it('a reef grounds a boat (not the Ghost) and its next move is ignored', () => {
    let t = table({ reefs: at([[1, 2]]) });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 1, moves: [{ boat: 1, dirs: [2] }] }); // B's skiff A3 -> B3, a reef
    expect(t.seats[1].boats[1].grounded).toBe(true);
    t = act(t, { type: 'bid', seat: 2, q: 2, lane: 2 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 3, moves: [{ boat: 1, dirs: [4] }] }); // A's Ghost B2 -> B3: not grounded
    expect(t.seats[0].boats[1].grounded).toBe(false);
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 4, moves: [{ boat: 1, dirs: [2] }] }); // ignored, un-grounds
    expect(t.seats[1].boats[1].pos).toEqual({ r: 1, c: 2 });
    expect(t.seats[1].boats[1].grounded).toBe(false);
  });

  it('coves: found once, never by the Ghost; finds count as salvage at the end', () => {
    let t = table({ coves: at([[1, 2]]) });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 1 });
    t = act(t, { type: 'bid', seat: 2, q: 2, lane: 2 });
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 3, moves: [{ boat: 1, dirs: [4] }] }); // Ghost onto the cove: nothing
    expect(t.seats[0].finds).toBe(0);
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 4, moves: [{ boat: 1, dirs: [2] }] }); // B's skiff finds it
    expect(t.seats[1].finds).toBe(1);
    expect(t.coves[0].claimed).toBe(true);
  });

  it('sides: correct sides earn one salvage, wrong ones cost one; involved seats cannot take one', () => {
    let t = table();
    t = act(t, { type: 'bid', seat: 0, q: 3, lane: 0 }); // row A: A1 (skiff) + B's three skiffs = 4 hulls: true
    t = act(t, { type: 'call', seat: 1, sides: [2, 1, 1] }); // seat 0 is the bidder: ignored; seat 2 backs the bid
    const ev = t.events.find((e) => e.type === 'sides') as any;
    expect(ev.sides).toEqual([0, 0, 1]);
    expect(t.seats[2].salvage).toBe(1);
    expect(t.seats[0].salvage).toBe(0);
  });

  it('whispers go to the partner only, two per table, crew tables only', () => {
    const seats = [
      S('A', ['skiff', 'skiff', 'skiff', 'skiff'], { team: 0, placement: at([[0, 0], [0, 1], [0, 2], [0, 3]]) }),
      S('B', ['skiff', 'skiff', 'skiff', 'skiff'], { team: 0, placement: at([[1, 0], [1, 1], [1, 2], [1, 3]]) }),
      S('C', ['skiff', 'skiff', 'skiff', 'skiff'], { team: 1, placement: at([[2, 0], [2, 1], [2, 2], [2, 3]]) }),
    ];
    let t = table({ seats, settings: { crew: true } });
    t = act(t, { type: 'whisper', seat: 0, lane: 5 });
    const d = t.events.find((e) => e.type === 'whisperDetail') as any;
    expect(d.to).toEqual([1, 0]);
    expect(d.lane).toBe(5);
    t = act(t, { type: 'whisper', seat: 0, lane: 1 });
    expect(() => act(t, { type: 'whisper', seat: 0, lane: 1 })).toThrow(RuleError);
    expect(() => act(table(), { type: 'whisper', seat: 0, lane: 1 })).toThrow(/crew/);
  });

  it('orders are judged at the end and pay two salvage', () => {
    let t = table();
    t = act(t, { type: 'bid', seat: 0, q: 3, lane: 0 });
    t = act(t, { type: 'call', seat: 1 }); // true: B loses a strike
    t = act(t, { type: 'bid', seat: 1, q: 2, lane: 4, surrender: 3 });
    t = act(t, { type: 'call', seat: 2 }); // column 1: A1, C's B1 and C1 hulls: true, C loses
    // A: quiet water (no second moves) -> done
    expect(judgeOrder(t, t.seats[0])).toBe(true);
    // C: treasure -> no finds
    expect(judgeOrder(t, t.seats[2])).toBe(false);
  });

  it('an order the fleet cannot complete is replaced', () => {
    const t = table({
      seats: [
        S('A', ['skiff', 'skiff', 'skiff', 'skiff'], { placement: at([[0, 0], [0, 1], [0, 2], [0, 3]]), order: { kind: 2, n: 0 } }),
        S('B', ['skiff', 'skiff', 'skiff', 'skiff'], { placement: at([[1, 0], [1, 1], [1, 2], [1, 3]]), order: { kind: 7, n: 0 } }),
      ],
    });
    expect(t.seats[0].order!.kind).toBe(3);
    expect(t.seats[1].order!.kind).toBe(0);
  });

  it('bots seal sensible sides', () => {
    let t = table();
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    expect(decideSides(t, 1)).toHaveLength(3);
  });
});

import { decide, tableFromChain } from '../src';
describe('chain view', () => {
  it('rebuilds a seat view the bots can decide from, matching the full table for that seat', () => {
    let t = table();
    t = act(t, { type: 'bid', seat: 0, q: 2, lane: 0 });
    const own = t.seats[1];
    const view = tableFromChain({
      settings: { ...t.settings, seats: 3 },
      round: t.round,
      opener: t.opener,
      toAct: t.toAct,
      phase: 'bidding',
      bid: t.bid,
      seats: t.seats.map((s) => ({
        team: s.team,
        fleet: s.fleet.map((c) => ['skiff', 'freighter', 'ghost', 'runner'].indexOf(c)),
        traits: [0, 0, 0, 0],
        strikes: s.strikes,
        out: s.out,
        pendingSurrender: s.pendingSurrender,
        alive: s.boats.map((b) => b.alive),
        pingsLeft: s.pingsLeft,
        pingUsedThisRound: s.pingUsedThisRound,
        secondMoves: s.secondMoves,
        mods: { freeExtraMove: false, pingEveryRound: false, extraPings: 0 },
      })),
      events: [{ type: 'bid', round: 1, seat: 0, q: 2, lane: 0 }],
      own: { seat: 1, cells: own.boats.map((b) => b.pos.r * 4 + b.pos.c), states: [0, 0, 0, 0], assignment: [0, 1, 2, 3] },
      seed: t.seed,
    });
    const a = decide(view, 1)[0];
    expect(['bid', 'call', 'ping']).toContain(a.type);
    expect(view.seats[1].boats.map((b) => b.pos)).toEqual(own.boats.map((b) => b.pos));
  });
});
