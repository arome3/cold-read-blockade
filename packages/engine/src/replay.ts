// Replay and audit. Once a table ends, everything becomes public: the starting placement
// (rebuilt from the seed here; decrypted from chain on Sepolia) and every action.
// The audit rebuilds the table, re-applies every action, recounts every swept lane,
// and re-runs each bot's policy to check it took the action its own boats justified.

import { POLICIES, Policy, decide } from './bots';
import { act, createTable } from './rules';
import { Action, Cell, GameEvent, Table, inLane, CLASS_INFO } from './types';

export interface AuditLine {
  ok: boolean;
  text: string;
}

export interface Audit {
  ok: boolean;
  lines: AuditLine[];
  frames: { action: Action; table: Table }[];
}

/** Hull count in a lane at a given moment, from public end-of-table data. */
export function recount(t: Table, lane: number): number {
  let n = 0;
  for (const s of t.seats) if (!s.out) for (const b of s.boats) if (b.alive && inLane(b.pos, lane)) n += CLASS_INFO[b.cls].hull;
  return n;
}

const sameAction = (a: Action, b: Action) => JSON.stringify(a) === JSON.stringify(b);

/** `scripted` lists actions a tutorial played for a bot; they are reported as such instead of checked against the policy. */
export function audit(finished: Table, policies: Record<number, Policy> = {}, scripted: number[] = []): Audit {
  const lines: AuditLine[] = [];
  const frames: { action: Action; table: Table }[] = [];
  let t = createTable(finished.spec);
  let verdictIdx = 0;
  for (const [ai, a] of finished.actions.entries()) {
    const before = t;
    // Bot check: the policy, run on what the bot could see, must produce this action.
    const seat = before.seats[a.seat];
    if (seat.kind === 'bot' && scripted.includes(ai)) {
      lines.push({ ok: true, text: `${seat.name}: lesson move, scripted by the tutorial` });
    } else if (seat.kind === 'bot' && a.type !== 'timeout') {
      const policy = policies[a.seat] ?? POLICIES[seat.policy ?? 'simple'];
      const expected = decide(before, a.seat, { policy })[0];
      const ok = !!expected && sameAction(expected, a);
      if (!ok) lines.push({ ok: false, text: `${seat.name}: action differs from its committed policy` });
    }
    if (a.type === 'call' && before.bid) {
      // Apply the caller's moves first, as the contract does, then recount.
      const after = act(before, a);
      const v = after.events.filter((e) => e.type === 'verdict').slice(-1)[0] as Extract<GameEvent, { type: 'verdict' }>;
      // Recount independently: who was in play before the verdict, where they sat after the caller moved.
      let count = 0;
      for (const s of before.seats) {
        if (s.out) continue;
        for (const b of s.boats) {
          if (!b.alive) continue;
          const pos = after.seats[s.id].boats[b.id].pos;
          if (inLane(pos, before.bid.lane)) count += CLASS_INFO[b.cls].hull;
        }
      }
      const pass = count >= before.bid.q;
      lines.push({
        ok: pass === v.pass,
        text: `Round ${before.round}: "${before.bid.q} in ${'ABCD1234'[before.bid.lane]}" — ${count} hull(s) counted, ${v.pass ? 'PASS' : 'SEIZED'}`,
      });
      verdictIdx++;
      t = after;
    } else {
      t = act(before, a);
    }
    frames.push({ action: a, table: t });
  }
  const sameEvents = JSON.stringify(t.events) === JSON.stringify(finished.events);
  lines.push({ ok: sameEvents, text: sameEvents ? 'Every event matches the recorded table' : 'Events differ from the recorded table' });
  const bots = finished.seats.filter((s) => s.kind === 'bot');
  if (bots.length && !lines.some((l) => !l.ok && l.text.includes('policy'))) lines.push({ ok: true, text: `${bots.map((b) => b.name).join(', ')}: every move matches the committed policy` });
  void verdictIdx;
  return { ok: lines.every((l) => l.ok), lines, frames };
}

/** Positions of every boat after each action, for drawing tracks. */
export function tracks(t: Table): { seat: number; boat: number; name: string; path: Cell[] }[] {
  return t.seats.flatMap((s) => s.boats.map((b) => ({ seat: s.id, boat: b.id, name: b.name, path: b.track })));
}
