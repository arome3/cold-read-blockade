// Tells: what a rival does while deciding. The game is called Cold Read, so reading people has to be real.
// A bluffing rival usually shows a nervous tell; an honest one usually stays calm. Usually, not always:
// each persona has its own tells and its own pattern (TELL_PROFILE), and the case file keeps score so a
// player can learn who to trust (odds tuned by simulation, below). Tells are drawn from the table seed, so the same table shows the same tells.
import { Action, Table, hashSeed, laneCount } from '@blockade/engine';

export interface Tell {
  seat: number;
  /** index of the bid event this tell came before */
  at: number;
  round: number;
  text: string;
  nervous: boolean;
  /** whether the bid was a lie when it was made (known to the table, shown only at the end) */
  bluff: boolean;
  bid: { q: number; lane: number };
}

const TELLS: Record<string, { calm: string[]; nervous: string[] }> = {
  runner: {
    calm: ['leans back and yawns', 'counts on his fingers, slowly', 'hums a shanty'],
    nervous: ['glances at the patrol boat', 'wipes his hands on his coat', 'laughs a beat too early'],
  },
  fence: {
    calm: ['examines his nails', 'smiles without looking up', 'slides a coin across his knuckles'],
    nervous: ['drums his fingers on the rail', 'checks the chart twice', 'stops the coin mid-roll'],
  },
  colonel: {
    calm: ['sits perfectly still', 'folds his hands', 'nods once at the chart'],
    nervous: ['straightens his cuffs', 'clears his throat', 'taps the table, twice'],
  },
  clerk: {
    calm: ['writes a neat figure in the ledger', 'adjusts his spectacles', 'turns a page'],
    nervous: ['crosses out a figure', 'loosens his collar', 'recounts the ledger'],
  },
  captain: {
    calm: ['watches the water', 'shrugs', 'pours a cup of tea'],
    nervous: ['looks away from the lamp', 'shifts in her seat', 'grips the rail'],
  },
};

// Tuned with tools/sim/tells.ts (2,500 tables a setting). At 70% / 25% a nervous tell came before a lie 62% of
// the time and a player who called on it did no better than one who ignored tells. At 82% / 16% a nervous tell
// comes before a lie about three times in four and a calm one about one in ten: reading pays, and still misleads.
//
// Each rival has a pattern of its own, so reading people is learning people, not checking one signal:
// the Clerk is reliable, the Fence gives the classic tell, the Colonel is stone-faced (his tells mean little), and
// the Runner is backwards: cool when he lies, fidgety when he tells the truth. The end of a table scores each one.
export const TELL_PROFILE: Record<string, { lie: number; honest: number; note: string }> = {
  clerk: { lie: 0.9, honest: 0.08, note: 'reliable: nervous means a lie' },
  fence: { lie: 0.82, honest: 0.16, note: 'the classic: nervous usually means a lie' },
  colonel: { lie: 0.55, honest: 0.45, note: 'stone-faced: his tells mean little' },
  runner: { lie: 0.2, honest: 0.75, note: 'backwards: calm when he lies, fidgety when honest' },
  captain: { lie: 0.8, honest: 0.2, note: 'the classic' },
};
const profile = (persona: string) => TELL_PROFILE[persona] ?? TELL_PROFILE.captain;

/** The tell a bot shows before `a`, judged on the table after its moves (`next`). Only bids get a tell. */
export function tellFor(before: Table, next: Table, seat: number, a: Action | undefined, force?: boolean): Tell | null {
  if (!a || a.type !== 'bid') return null;
  const persona = TELLS[next.seats[seat].policy ?? ''] ? next.seats[seat].policy! : 'captain';
  const bluff = laneCount(next, a.lane) < a.q;
  const r1 = hashSeed(`tell:${before.seed}:${seat}:${before.events.length}`) / 0xffffffff;
  const r2 = hashSeed(`tellpick:${before.seed}:${seat}:${before.events.length}`);
  const pr = profile(persona);
  const nervous = force ?? r1 < (bluff ? pr.lie : pr.honest);
  const pool = TELLS[persona][nervous ? 'nervous' : 'calm'];
  return { seat, at: before.events.length, round: before.round, text: pool[r2 % pool.length], nervous, bluff, bid: { q: a.q, lane: a.lane } };
}

/** What a player could have learned: per rival, how often a nervous or a calm tell came before a lie. */
export function tellScore(tells: Tell[]) {
  const by = new Map<number, { nervous: number; nervousLies: number; calm: number; calmLies: number }>();
  for (const t of tells) {
    const s = by.get(t.seat) ?? { nervous: 0, nervousLies: 0, calm: 0, calmLies: 0 };
    if (t.nervous) {
      s.nervous++;
      if (t.bluff) s.nervousLies++;
    } else {
      s.calm++;
      if (t.bluff) s.calmLies++;
    }
    by.set(t.seat, s);
  }
  return by;
}

/**
 * A tell for a bot on chain. It cannot know the rivals' boats, so "bluffing" is what it believes: the chance,
 * given only its own boats, that the bid is true. The bot itself draws the tell before it sends the bid.
 */
export function tellForBelief(persona: string, pTrue: number, salt: string): { text: string; nervous: boolean; bluff: boolean } {
  const pool = TELLS[persona] ?? TELLS.captain;
  const bluff = pTrue < 0.5;
  const pr = profile(persona);
  const nervous = hashSeed(`tell:${salt}`) / 0xffffffff < (bluff ? pr.lie : pr.honest);
  const list = pool[nervous ? 'nervous' : 'calm'];
  return { text: list[hashSeed(`tellpick:${salt}`) % list.length], nervous, bluff };
}

/** What you have seen of each rival across tables, kept in this browser: their tells against the truth. */
export interface FileEntry { nervous: number; nervousLies: number; calm: number; calmLies: number; tables: number }
export type Dossier = Record<string, FileEntry>;
const DOSSIER = 'blockade.dossier';
export function loadDossier(): Dossier {
  try {
    return JSON.parse(localStorage.getItem(DOSSIER) ?? '{}') as Dossier;
  } catch {
    return {};
  }
}
/** Add one finished table's tells, scored per persona (several seats may share one). */
export function fileTable(byPersona: Map<string, Omit<FileEntry, 'tables'>>): Dossier {
  const d = loadDossier();
  for (const [p, s] of byPersona) {
    const e = d[p] ?? { nervous: 0, nervousLies: 0, calm: 0, calmLies: 0, tables: 0 };
    d[p] = { nervous: e.nervous + s.nervous, nervousLies: e.nervousLies + s.nervousLies, calm: e.calm + s.calm, calmLies: e.calmLies + s.calmLies, tables: e.tables + 1 };
  }
  try {
    localStorage.setItem(DOSSIER, JSON.stringify(d));
  } catch {}
  return d;
}
/** The read the file supports once it holds enough tells: what a nervous tell means for this rival. */
export const FILE_NOTES: Record<string, string> = {
  clerk: 'An open book: when he fidgets, he is almost always lying.',
  fence: 'Fidgets on most lies, rarely when honest.',
  captain: 'Fidgets on most lies.',
  colonel: 'A wall: his tells are close to a coin flip. Read the bids, not the man.',
  runner: 'Backwards: he fidgets when he tells the truth, and goes still when he lies.',
};
export const FILE_REVEAL_AT = 8;
