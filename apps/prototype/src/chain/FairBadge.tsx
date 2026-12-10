import { useEffect, useState } from 'react';
import type { Address } from 'viem';
import { fairness } from './game';

/** Proof, read from the table itself, that nobody picked its hidden hazards and orders. Read again whenever the
 *  table changes phase: a player-made table is only settled once it has started. */
export function FairBadge({ table, phase }: { table: Address; phase?: string }) {
  const [f, setF] = useState<Awaited<ReturnType<typeof fairness>> | null>(null);
  useEffect(() => {
    let live = true;
    fairness(table).then((x) => live && setF(x)).catch(() => {});
    return () => {
      live = false;
    };
  }, [table, phase]);
  if (!f) return null;
  if (!f.fair) {
    const why = f.reason === 'preset' ? 'Hazards set by the creator' : f.reason === 'modded' ? 'Uneven seats' : 'Not a Cold Read table';
    return <span className="fair-badge bad" title={f.creator ? `Creator ${f.creator}` : undefined}>⚠ {why}</span>;
  }
  if (!f.final) {
    return (
      <span className="fair-badge wait" title="A player opened this table. Until it starts its creator could still preset it; the app checks again before the start.">
        ◌ Fair so far<span className="fb-long"> · checked again at the start</span>
      </span>
    );
  }
  return (
    <span
      className="fair-badge ok"
      title={
        f.by === 'contract'
          ? 'Opened by the Lobby or Ladder contract, which has no code that presets a table: coves, reefs and every order come from FHE.randEuint8.'
          : 'presetDone is false and no seat has a bonus: coves, reefs and every order came from FHE.randEuint8 on chain.'
      }
    >
      ✓ <span className="fb-long">Hazards &amp; orders </span>drawn on chain{f.by === 'contract' ? ' · by contract' : ''}
    </span>
  );
}
