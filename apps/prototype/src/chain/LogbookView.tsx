// The logbook: daily strait and free voyages recorded on Sepolia, replayed in this browser and ranked.
import { useEffect, useState } from 'react';
import { type LogEntry, VOYAGEBOOK, dayOf, logbook } from './logbook';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export default function Logbook({ onExit }: { onExit: () => void }) {
  const today = new Date().toISOString().slice(0, 10);
  const [which, setWhich] = useState<'daily' | 'free'>('daily');
  const [rows, setRows] = useState<(LogEntry[] & { unreadable?: number }) | null>(null);
  const [error, setError] = useState('');
  const me = (() => {
    try {
      return localStorage.getItem('blockade.playerAddress')?.toLowerCase() ?? '';
    } catch {
      return '';
    }
  })();
  useEffect(() => {
    setRows(null);
    logbook(which === 'daily' ? dayOf(today) : 0)
      .then(setRows)
      .catch((e) => setError(String(e?.shortMessage ?? e?.message).slice(0, 200)));
  }, [which]);

  // best verified run per player first; runs that do not replay are listed below, unranked
  const best = new Map<string, LogEntry>();
  for (const r of rows ?? []) if (r.verified && (!best.has(r.player) || best.get(r.player)!.score < r.score)) best.set(r.player, r);
  const ranked = [...best.values()].sort((a, b) => b.score - a.score || Number(a.block - b.block));
  const rejected = (rows ?? []).filter((r) => !r.verified);
  return (
    <div className="stack" id="logbook">
      <header className="page-head">
        <p className="eyebrow">Voyages · replayed in your browser</p>
        <h1 className="display">The <em>logbook</em></h1>
        <p className="lead">Finished voyages recorded on Sepolia with their whole transcript. Each run is replayed here with the game's rules, every bot move checked against its policy. Only runs that replay to the score they claim are ranked.</p>
      </header>
      <div className="panel stack">
        <div className="seg">
          <button className={`btn small ${which === 'daily' ? '' : 'ghost'}`} onClick={() => setWhich('daily')}>Daily strait · {today}</button>
          <button className={`btn small ${which === 'free' ? '' : 'ghost'}`} onClick={() => setWhich('free')}>Free voyages</button>
        </div>
        {!VOYAGEBOOK && <p>No logbook is deployed.</p>}
        {error && <p className="error">{error}</p>}
        {rows === null && !error && <p>Reading and replaying runs…</p>}
        {!!rows?.unreadable && <p className="hint">The public Sepolia node no longer serves the oldest stretch of logs, so runs recorded before then are not shown. Everything it does serve is replayed and checked.</p>}
        {rows && (
          <table className="board">
            <thead>
              <tr><th>#</th><th>Captain</th><th>Score</th><th>Result</th><th>Tables</th><th>Crates</th><th>Pages</th></tr>
            </thead>
            <tbody>
              {!ranked.length && <tr><td colSpan={7}>No verified runs yet. Finish a voyage and record it.</td></tr>}
              {ranked.map((r, i) => (
                <tr key={`${r.player}${r.block}`} className={`${r.player.toLowerCase() === me ? 'me' : ''} ${i < 3 ? `podium p${i + 1}` : ''}`}>
                  <td className="rank">{String(i + 1).padStart(2, '0')}</td>
                  <td>{r.name || 'Captain'} <code>{short(r.player)}</code> <span className="trust t4">replayed</span></td>
                  <td className="score">{r.score}</td>
                  <td><span className={`tag ${r.status === 1 ? 'pass' : 'lost'}`}>{r.status === 1 ? 'Through the gate' : 'Lost'}</span></td>
                  <td>{r.tables}</td>
                  <td>{r.crates}</td>
                  <td>{r.pages}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {rejected.length > 0 && (
          <details>
            <summary>{rejected.length} run(s) that did not replay</summary>
            <ul className="log">{rejected.map((r) => <li key={`${r.player}${r.block}`}>{short(r.player)} claimed {r.score}: {r.problems[0]}</li>)}</ul>
          </details>
        )}
      </div>
      <div className="row"><button className="btn ghost" onClick={onExit}>← Back</button></div>
    </div>
  );
}
