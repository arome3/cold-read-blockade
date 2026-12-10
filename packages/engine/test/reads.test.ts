import { describe, expect, it } from 'vitest';
import { Action, POLICIES, Table, act, audit, createTable, decide, learned, playBotTurn, readPlayer } from '../src';

const fleet = [
  { name: 'a', cls: 'skiff' as const },
  { name: 'b', cls: 'freighter' as const },
  { name: 'c', cls: 'ghost' as const },
  { name: 'd', cls: 'runner' as const },
];

/** A human who always bids the cheapest raise in one lane and never calls, against the Fence and the Colonel. */
function timidTable(seed: number) {
  let t: Table = createTable({
    seed,
    settings: { sides: false, orders: false },
    seats: [
      { name: 'You', kind: 'human', fleet },
      { name: 'Fence', kind: 'bot', policy: 'fence', fleet },
      { name: 'Colonel', kind: 'bot', policy: 'colonel', fleet },
    ],
  });
  for (let guard = 0; guard < 300 && t.phase === 'bidding'; guard++) {
    if (t.toAct === 0) {
      const s = t.seats[0];
      const surrender = s.pendingSurrender ? s.boats.find((b) => b.alive)!.id : undefined;
      const q = t.bid ? (t.bid.lane < 7 ? t.bid.q : t.bid.q + 1) : 2;
      const lane = t.bid ? (t.bid.lane < 7 ? 7 : 7) : 7;
      const a: Action = t.bid && t.bid.lane === 7 ? { type: 'bid', seat: 0, q: t.bid.q + 1, lane, surrender } : { type: 'bid', seat: 0, q, lane, surrender };
      try {
        t = act(t, a);
      } catch {
        t = act(t, { type: 'call', seat: 0, surrender } as Action);
      }
    } else t = playBotTurn(t, t.toAct, act, { policy: POLICIES[t.seats[t.toAct].policy!] });
  }
  return t;
}

describe('bosses read the human', () => {
  it('reads public events only and names the habits', () => {
    const r = readPlayer(
      [
        { i: 0, round: 1, type: 'bid', seat: 0, q: 2, lane: 3 },
        { i: 1, round: 1, type: 'bid', seat: 0, q: 3, lane: 3 },
        { i: 2, round: 1, type: 'bid', seat: 0, q: 4, lane: 3 },
        { i: 3, round: 1, type: 'bid', seat: 0, q: 5, lane: 3 },
        { i: 4, round: 1, type: 'bid', seat: 0, q: 6, lane: 1 },
        { i: 5, round: 1, type: 'verdict', bid: { q: 6, lane: 1, seat: 0 }, caller: 1, pass: false, loser: 0 },
        { i: 6, round: 2, type: 'verdict', bid: { q: 5, lane: 3, seat: 0 }, caller: 2, pass: false, loser: 0 },
        { i: 7, round: 2, type: 'bid', seat: 0, q: 6, lane: 3 },
        { i: 8, round: 3, type: 'verdict', bid: { q: 6, lane: 3, seat: 0 }, caller: 1, pass: false, loser: 0 },
      ] as any,
      0,
    );
    expect(r).toMatchObject({ bids: 6, calls: 0, swept: 3, lies: 3, lane: 3 });
    const keys = learned(r).map((l) => l.key);
    expect(keys).toEqual(expect.arrayContaining(['liar', 'timid', 'lane']));
  });

  it('changes what a boss does, and the audit still replays every bot move', () => {
    let changed = 0;
    let decisions = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const t = timidTable(seed);
      expect(audit(t, { 1: POLICIES.fence, 2: POLICIES.colonel }).lines.filter((l) => !l.ok)).toEqual([]);
      // replay the table; at each boss decision, ask what it would do if nobody at the table were human
      let cur = createTable(t.spec);
      for (const a of t.actions) {
        if (a.seat !== 0 && a.type !== 'ping') {
          const blind = { ...cur, seats: cur.seats.map((x) => (x.id === 0 ? { ...x, kind: 'bot' as const } : x)) };
          const p = POLICIES[cur.seats[a.seat].policy!];
          decisions++;
          if (JSON.stringify(decide(cur, a.seat, { policy: p })) !== JSON.stringify(decide(blind, a.seat, { policy: p }))) changed++;
        }
        cur = act(cur, a);
      }
    }
    // a human who never calls gets bluffed more and has a lane read
    expect(changed).toBeGreaterThan(0); // reads need a few turns, so they change late decisions (about 6% here)
  });
});
