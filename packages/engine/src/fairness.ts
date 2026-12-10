/** Who dealt a table's hidden hazards and orders, judged from its public state.
 *  The table contract lets its creator preset them (`presetSecrets`) while seats are open, and give a seat a
 *  bonus at creation (`Mods`). Tables opened by the Lobby or the Ladder contract can do neither: those contracts
 *  have no code that calls `presetSecrets` and always pass empty mods. */
export interface TableDealing {
  isTable: boolean;
  preset: boolean;
  modded: boolean;
  creator: string;
  /** still open: a creator could preset until the table starts */
  open: boolean;
}

export type FairVerdict =
  | { fair: true; by: 'contract' | 'checked'; final: boolean }
  | { fair: false; reason: 'not-a-table' | 'preset' | 'modded' };

/** `dealers`: contracts known to never preset (the Lobby and the Ladder), lower-case or not. */
export function judgeDealing(d: TableDealing, dealers: string[]): FairVerdict {
  if (!d.isTable) return { fair: false, reason: 'not-a-table' };
  if (d.preset) return { fair: false, reason: 'preset' };
  if (d.modded) return { fair: false, reason: 'modded' };
  const byContract = dealers.some((a) => a && a.toLowerCase() === d.creator.toLowerCase());
  // a table opened by a player is only settled once it starts: before that its creator could still preset
  return { fair: true, by: byContract ? 'contract' : 'checked', final: byContract || !d.open };
}
