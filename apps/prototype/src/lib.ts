import { CLASS_INFO, GameEvent, Table, cellName, hashSeed, inLane, laneName } from '@blockade/engine';

/** Lanes in plain words: rows are A to D, columns 1 to 4. */
export const laneLabel = (l: number) => (l < 4 ? `Row ${'ABCD'[l] ?? '?'}` : `Column ${l - 3}`);
/** The short form, for tight spots like the bid button. */
export const laneShort = (l: number) => (l < 4 ? `Row ${'ABCD'[l] ?? '?'}` : `Col ${l - 3}`);
import type { Tell } from './tells';
import { useEffect, useState } from 'react';

export type Pace = 'instant' | 'chain' | 'chain3';
export const PACES: Record<Pace, { label: string; action: number; verdict: number; note: string }> = {
  instant: { label: 'Instant', action: 650, verdict: 2600, note: 'For learning the rules' },
  chain: { label: 'Sepolia pace', action: 12000, verdict: 30000, note: 'About 12 s a move and 30 s a verdict, as on chain' },
  chain3: { label: 'Sepolia pace ×3', action: 4000, verdict: 10000, note: 'Chain timings sped up three times' },
};

export const SEAT_COLORS = ['var(--you)', 'var(--r1)', 'var(--r2)', 'var(--r3)'];

export const CLASS_GLYPH: Record<string, string> = { skiff: '◆', freighter: '■', ghost: '◇', runner: '▲' };

/** A short stand-in for the on-chain ciphertext handle; changes whenever the boat moves. */
export function cipher(seed: number, seat: number, boat: number, moves: number): string {
  const h = hashSeed(`${seed}:${seat}:${boat}:${moves}`).toString(16).padStart(8, '0');
  return `0x${h.slice(0, 4)}…${h.slice(4, 8)}`;
}

export interface CaseEntry {
  key: string;
  round: number;
  kind: 'pass' | 'seized' | 'private' | 'info' | 'tell';
  text: string;
  stale?: boolean;
}

/** Plain statements derived from what seat `me` has seen. */
export function caseFile(t: Table, me: number, ownAtVerdict: Record<number, number>, tells: Tell[] = []): CaseEntry[] {
  const seen = t.events.filter((e) => !e.to || e.to.includes(me));
  const name = (s: number) => (s === me ? 'You' : t.seats[s].name);
  const boatName = (s: number, b: number) => (s === me ? t.seats[s].boats[b].name : `${t.seats[s].name}'s boat ${b + 1}`);
  const out: CaseEntry[] = [];
  const movedAfter = (i: number) => seen.filter((e) => e.i > i && e.type === 'moved' && e.seat !== me).length;
  const pending = [...tells].sort((a, b) => a.at - b.at);
  const flush = (upTo: number) => {
    while (pending.length && pending[0].at <= upTo) {
      const tl = pending.shift()!;
      out.push({ key: `t${tl.at}`, round: tl.round, kind: 'tell', text: `${name(tl.seat)} ${tl.text}, then bids ${tl.bid.q} in ${laneLabel(tl.bid.lane)}.` });
    }
  };
  for (const e of seen) {
    flush(e.i);
    switch (e.type) {
      case 'verdict': {
        const own = ownAtVerdict[e.i] ?? 0;
        const rival = e.bid.q - own;
        const lane = laneLabel(e.bid.lane);
        const moved = movedAfter(e.i);
        const claim = `"${e.bid.q} in ${lane}" by ${name(e.bid.seat)}`;
        const text = e.pass
          ? `${claim}: PASS. At least ${e.bid.q} hulls were in ${lane}; you had ${own}, ${rival > 0 ? `so rivals had at least ${rival}` : 'so your own boats already made it true'}.`
          : `${claim}: SEIZED. Fewer than ${e.bid.q} hulls were in ${lane}; you had ${own}, so rivals had at most ${Math.max(0, rival - 1)}.`;
        out.push({ key: `v${e.i}`, round: e.round, kind: e.pass ? 'pass' : 'seized', text: moved ? `${text} Rivals have moved ${moved} time${moved > 1 ? 's' : ''} since.` : text, stale: moved > 1 });
        break;
      }
      case 'pingAnswer':
        out.push({ key: `p${e.i}`, round: e.round, kind: 'private', text: `Ping: ${t.seats[e.target].name} had ${e.count} boat${e.count === 1 ? '' : 's'} in ${laneLabel(e.lane)}.`, stale: movedAfter(e.i) > 0 });
        break;
      case 'ping':
        if (e.seat !== me) out.push({ key: `q${e.i}`, round: e.round, kind: 'info', text: `${name(e.seat)} pinged ${name(e.target)}.` });
        break;
      case 'spotted':
        out.push({ key: `s${e.i}`, round: e.round, kind: 'info', text: `Patrol spotted ${boatName(e.seat, e.boat)} at ${cellName(e.pos)} running hot.` });
        break;
      case 'find':
        out.push({ key: `f${e.i}`, round: e.round, kind: 'private', text: `Your ${t.seats[me].boats[e.boat].name} found a cove at ${cellName(e.pos)}. Only you know.` });
        break;
      case 'aground':
        out.push({ key: `a${e.i}`, round: e.round, kind: 'private', text: `Your ${t.seats[me].boats[e.boat].name} ran aground at ${cellName(e.pos)}; its next move is lost.` });
        break;
      case 'signalDetail':
        if (e.seat !== me) out.push({ key: `g${e.i}`, round: e.round, kind: 'private', text: `Signal from ${name(e.seat)}: their ${t.seats[e.seat].boats[e.boat].name} is at ${cellName(e.pos)}.`, stale: movedAfter(e.i) > 0 });
        break;
      case 'surrender':
        out.push({ key: `u${e.i}`, round: e.round, kind: 'info', text: `${name(e.seat)} gave up ${e.seat === me ? t.seats[me].boats[e.boat].name : `boat ${e.boat + 1}`} to the patrol.` });
        break;
      case 'out':
        out.push({ key: `o${e.i}`, round: e.round, kind: 'info', text: `${name(e.seat)} ${e.reason === 'timeout' ? 'timed out' : e.seat === me ? 'are out of the strait' : 'is out of the strait'}.` });
        break;
    }
  }
  flush(Infinity);
  return out.reverse();
}

/** Own hulls in a lane, for the case file at the moment of a verdict. */
export function ownHulls(t: Table, me: number, lane: number): number {
  return t.seats[me].boats.filter((b) => b.alive && inLane(b.pos, lane)).reduce((n, b) => n + CLASS_INFO[b.cls].hull, 0);
}

export function lastHeat(t: Table, seat: number): number[] {
  const heat = t.seats[seat].boats.map(() => 0);
  for (const e of t.events) if (e.type === 'moved' && e.seat === seat) heat[e.boat] = e.heat;
  for (const e of t.events) if (e.type === 'spotted' && e.seat === seat) heat[e.boat] = 0;
  return heat;
}

export function movesOf(t: Table, seat: number, boat: number): number {
  return t.events.filter((e) => e.type === 'moved' && e.seat === seat && e.boat === boat).length;
}

export function eventsSince(t: Table, i: number): GameEvent[] {
  return t.events.slice(i);
}

export function safeStore<T>(key: string, value?: T): T | undefined {
  try {
    if (value === undefined) {
      const raw = localStorage.getItem(key);
      return raw ? (JSON.parse(raw) as T) : undefined;
    }
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage unavailable */
  }
  return value;
}

/** True once something has been loading for longer than `ms`: screens then offer a retry instead of a spinner. */
export function useSlow(loading: boolean, ms = 12000) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!loading) return;
    const id = setTimeout(() => setSlow(true), ms);
    return () => clearTimeout(id);
  }, [loading, ms]);
  return slow;
}
