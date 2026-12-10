import { describe, expect, it } from 'vitest';
import { type BoatClass, CLASS_INFO, type SeatSpec, type Table, act, audit, playBotTurn, results, validateFleet } from '../src';
import { createTable } from '../src';

// Property fuzzing of the rules: hundreds of random tables (seats, settings, fleets, traits, mods, policies),
// played out by the bots, with invariants checked after every action, plus random illegal actions that must be
// refused without touching the table.
class R {
  constructor(private s: number) {}
  next() {
    this.s = (Math.imul(this.s, 1664525) + 1013904223) >>> 0;
    return this.s / 2 ** 32;
  }
  int(n: number) {
    return Math.floor(this.next() * n);
  }
  pick<T>(xs: readonly T[]) {
    return xs[this.int(xs.length)];
  }
}
const CLASSES: BoatClass[] = ['skiff', 'freighter', 'ghost', 'runner'];
const TRAITS = [undefined, 'quiet', 'sharp-eyed', 'lucky'] as const;
const POLICIES = ['clerk', 'fence', 'colonel', 'runner'];

function randomTable(seed: number): Table {
  const r = new R(seed);
  const n = 2 + r.int(3);
  const crew = n >= 3 && r.int(4) === 0;
  const seats: SeatSpec[] = Array.from({ length: n }, (_, i) => {
    let fleet: BoatClass[];
    do fleet = Array.from({ length: 4 }, () => r.pick(CLASSES));
    while (validateFleet(fleet));
    return {
      name: `S${i}`,
      kind: 'bot',
      policy: r.pick(POLICIES),
      team: crew ? (i === n - 1 ? 1 : 0) : undefined,
      fleet: fleet.map((cls, k) => ({ name: `b${k}`, cls, trait: r.int(3) === 0 ? r.pick(TRAITS) : undefined })),
      mods: r.int(4) === 0 ? { freeExtraMove: r.int(2) === 0, pingEveryRound: r.int(2) === 0, extraPings: r.int(2) } : undefined,
    } as SeatSpec;
  });
  return createTable({
    seats,
    seed,
    settings: {
      strikes: 1 + r.int(3),
      heatLimit: 2 + r.int(2),
      coves: r.int(4),
      reefs: r.int(4),
      movement: r.int(5) !== 0,
      sides: !crew && r.int(2) === 0,
      orders: r.int(2) === 0,
      pingsPerSeat: r.int(3),
      crew,
      ...(r.int(6) === 0 ? { seizeOnLoss: false, maxRounds: 3 + r.int(4) } : { seizeOnLoss: true, maxRounds: r.int(4) === 0 ? 3 + r.int(4) : 0 }),
    },
  });
}

function invariants(t: Table) {
  const st = t.settings;
  expect(['bidding', 'finished']).toContain(t.phase);
  for (const s of t.seats) {
    expect(s.strikes).toBeGreaterThanOrEqual(0);
    expect(s.strikes).toBeLessThanOrEqual(st.strikes);
    for (const b of s.boats) {
      expect(b.pos.r).toBeGreaterThanOrEqual(0);
      expect(b.pos.r).toBeLessThan(4);
      expect(b.pos.c).toBeGreaterThanOrEqual(0);
      expect(b.pos.c).toBeLessThan(4);
      expect(b.heat).toBeGreaterThanOrEqual(0);
      expect(b.heat).toBeLessThanOrEqual(st.heatLimit);
      expect(CLASS_INFO[b.cls]).toBeDefined();
      if (b.seized) expect(b.alive).toBe(false);
    }
    if (!s.out) expect(s.boats.some((b) => b.alive)).toBe(true);
  }
  if (t.phase === 'bidding') {
    expect(t.seats[t.toAct].out).toBe(false);
    if (t.bid) expect(t.bid.lane).toBeGreaterThanOrEqual(0);
  }
}

describe('fuzz: random tables keep every invariant', () => {
  it('refuses a table that could never end (no seizures and no round limit)', () => {
    expect(() => createTable({ seats: randomTable(1).spec.seats, seed: 1, settings: { seizeOnLoss: false, maxRounds: 0 } })).toThrow(/round limit/);
  });

  const N = Number(process.env.FUZZ_TABLES ?? 400);
  it(`${N} random tables play out, finish, pass the audit, and refuse illegal actions`, () => {
    let refused = 0;
    for (let seed = 1; seed <= N; seed++) {
      let t = randomTable(seed * 7919);
      const r = new R(seed);
      invariants(t);
      for (let i = 0; i < 600 && t.phase === 'bidding'; i++) {
        // an illegal action: a seat out of turn, or nonsense; it must throw and leave the table as it was
        const other = t.seats.findIndex((s, k) => k !== t.toAct && !s.out);
        const bad: any = r.pick([
          other >= 0 ? { type: 'bid', seat: other, q: 3, lane: 0 } : { type: 'bid', seat: t.toAct, q: 0, lane: 0 },
          { type: 'bid', seat: t.toAct, q: 1 + r.int(30), lane: 8 + r.int(5) },
          { type: 'bid', seat: t.toAct, q: 0, lane: r.int(8) },
          { type: 'ping', seat: t.toAct, target: t.toAct, lane: 0 },
          { type: 'call', seat: t.bid ? t.bid.seat : t.toAct },
        ]);
        const before = JSON.stringify(t);
        let threw = false;
        try {
          act(t, bad);
        } catch {
          threw = true;
        }
        expect(threw, `seed ${seed}: ${JSON.stringify(bad)} was accepted`).toBe(true);
        expect(JSON.stringify(t)).toBe(before);
        refused++;
        t = playBotTurn(t, t.toAct, act);
        invariants(t);
      }
      expect(t.phase, `seed ${seed} did not finish`).toBe('finished');
      const res = results(t);
      expect(res.length).toBe(t.seats.length);
      const a = audit(t);
      expect(JSON.stringify(a.lines.filter((l) => !l.ok)), `seed ${seed} audit`).toBe("[]");
    }
    expect(refused).toBeGreaterThan(N);
  }, 600_000);
});
