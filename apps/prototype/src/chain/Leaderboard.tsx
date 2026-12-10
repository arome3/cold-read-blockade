// The ranked ladder: the latest ratings file, read from the Ladder contract's publishing transaction, its hash
// checked against the one stored on chain, and recomputable from the chain in this browser.
import { useEffect, useState } from 'react';
import { keccak256 } from 'viem';
import { publicClient } from './fhe';
import { useSlow } from '../lib';
import { LADDER, LADDER_RULES, type LadderFile, computeLadder, encodeLadder, latestLadder } from './ladder';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export default function Leaderboard({ onExit, onWatch }: { onExit: () => void; onWatch: (t: string) => void }) {
  const [pub, setPub] = useState<Awaited<ReturnType<typeof latestLadder>> | undefined>(undefined);
  const [error, setError] = useState('');
  const [check, setCheck] = useState('');
  const me = (() => {
    try {
      return localStorage.getItem('blockade.playerAddress')?.toLowerCase() ?? '';
    } catch {
      return '';
    }
  })();

  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError('');
    latestLadder(publicClient as any).then(setPub).catch((e) => setError(String(e?.shortMessage ?? e?.message).slice(0, 200)));
  }, [attempt]);
  const slow = useSlow(pub === undefined && !!LADDER, 12000);

  const recompute = async (f: LadderFile) => {
    setCheck('Recomputing from the chain…');
    try {
      const again = encodeLadder(await computeLadder(publicClient as any, f.day, BigInt(f.cutoffBlock)));
      setCheck(keccak256(again) === pub!.root ? 'Recomputed here from the chain: identical to what was published.' : 'Recomputed here: DIFFERENT from what was published.');
    } catch (e: any) {
      setCheck(`Could not recompute: ${String(e?.shortMessage ?? e?.message).slice(0, 160)}`);
    }
  };

  const f = pub?.file;
  return (
    <div className="stack" id="ladder">
      <header className="page-head">
        <p className="eyebrow">Ranked · published daily on chain</p>
        <h1 className="display">The <em>ladder</em></h1>
        <p className="lead">OpenSkill ratings from every ranked table. The file is posted in calldata, its hash is stored on chain, and this page recomputes it from the chain's own events.</p>
      </header>
      <div className="panel stack">
        {!LADDER && <p>No ladder is deployed.</p>}
        {error && <p className="error">{error}</p>}
        {pub === undefined && LADDER && <p>Reading the ladder from Sepolia…</p>}
        {(slow || error) && pub === undefined && (
          <p className="hint">
            The public Sepolia node is slow to answer right now. <button className="btn small ghost" onClick={() => { setPub(undefined); setAttempt((x) => x + 1); }}>Try again</button>
          </p>
        )}
        {pub === null && <p>No ratings published yet. Play a ranked table: ratings are published once a day.</p>}
        {f && (
          <>
            <div className="stat-row">
              <div className="stat"><span>Day</span><b>{new Date(f.day * 86_400_000).toISOString().slice(5, 10)}</b></div>
              <div className="stat"><span>Ranked games</span><b>{f.games.length}</b></div>
              <div className="stat"><span>Cutoff block</span><b className="mono small-num">{f.cutoffBlock}</b></div>
              <div className={`stat ${pub!.matches ? 'me' : ''}`}><span>On-chain hash</span><b className={pub!.matches ? 'ok' : 'error'}>{pub!.matches ? 'Matches' : 'Mismatch'}</b></div>
            </div>
            <table className="board">
              <thead>
                <tr><th>#</th><th>Player</th><th>Score</th><th>Games</th><th>Wins</th></tr>
              </thead>
              <tbody>
                {!f.players.length && <tr><td colSpan={5}>No rated games in this file yet.</td></tr>}
                {f.players.map((p, i) => (
                  <tr key={p.address} className={`${p.address.toLowerCase() === me ? 'me' : ''} ${i < 3 ? `podium p${i + 1}` : ''}`}>
                    <td className="rank">{String(i + 1).padStart(2, '0')}</td>
                    <td><code>{short(p.address)}</code>{p.house ? <span className="trust t4">{p.house}</span> : null}{p.address.toLowerCase() === me ? ' (you)' : ''}</td>
                    <td className="score" title={`mu ${p.mu}, sigma ${p.sigma}`}>{p.score.toFixed(2)}</td>
                    <td>{p.games}</td>
                    <td>{p.wins}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="row">
              <button className="btn gold small" id="recompute" onClick={() => recompute(f)} disabled={check === 'Recomputing from the chain…'}>{check === 'Recomputing from the chain…' ? 'Recomputing…' : 'Recompute from the chain'}</button>
              {check && <span>{check}</span>}
            </div>
            <details>
              <summary>Recent ranked games</summary>
              <ul className="log">
                {f.games.slice(-12).reverse().map((g) => (
                  <li key={g.table}>
                    <a href="#" onClick={(e) => { e.preventDefault(); onWatch(g.table); }}>{short(g.table)}</a> · {g.places.map((p) => `${p.place}. ${short(p.player)} (${p.salvage})`).join('  ')}
                  </li>
                ))}
              </ul>
            </details>
            {f.skipped.length > 0 && (
              <details>
                <summary>Tables not counted</summary>
                <ul className="log">{f.skipped.map((x) => <li key={x.table}>{short(x.table)}: {x.why}</li>)}</ul>
              </details>
            )}
            <p className="hint">{LADDER_RULES}</p>
          </>
        )}
      </div>
      <div className="row"><button className="btn ghost" onClick={onExit}>← Back</button></div>
    </div>
  );
}
