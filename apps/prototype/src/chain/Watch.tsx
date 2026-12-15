// Watching a table on Sepolia: only what the chain has made public. No wallet, no decryption.
import { LANES, tableFromChain } from '@blockade/engine';
import { useEffect, useMemo, useState } from 'react';
import { type Address, zeroAddress } from 'viem';
import { useWorldScene } from '../worldState';
import { Corners, Portrait } from '../art';
import { isMuted, setMuted, useEventSounds } from '../sound';
import { ARENA, ARENA_ABI, publicClient } from './fhe';
import { SeatClient, arenaNames } from './game';
import { FairBadge } from './FairBadge';
import { FogLift } from './FogLift';
import { commentary } from './commentary';
import { laneLabel } from '../lib';

const TRUST = ['', 'Bot', 'Committed', 'Attested', 'House · TDX'];

/** A finished table we keep the full public log of (from Etherscan): replays work even on a pruned RPC. */
export const REPLAY_TABLE = '0x05353EA7C138EEa63beccb8755ea8c362cE5EBAd' as Address;

export default function Watch({ table, onExit, replay = false }: { table: Address; onExit: () => void; replay?: boolean }) {
  const viewer = useMemo(() => {
    const c = new SeatClient(table, { address: zeroAddress } as any, 'Spectator');
    return c;
  }, [table]);
  const [snap, setSnap] = useState<Awaited<ReturnType<SeatClient['snapshot']>> | null>(null);
  const [trust, setTrust] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [muted, setM] = useState(isMuted());

  // replay: the saved log is played back event by event; the board shows what had happened up to that point
  const [step, setStep] = useState(0);
  const [speed, setSpeed] = useState(() => {
    const v = Number(new URLSearchParams(location.search).get('speed'));
    return [1, 2, 4].includes(v) ? v : 1;
  });
  const [played, setPlayed] = useState('');
  const [seatsMeta, setSeatsMeta] = useState<{ name: string; who?: string }[]>([]);
  useEffect(() => {
    if (!replay) return;
    let stop = false;
    (async () => {
      try {
        const saved = await (await fetch(`${import.meta.env.BASE_URL}replays/${table}.json`)).json();
        viewer.staticLogs = saved.logs;
        if (saved.seats) setSeatsMeta(saved.seats);
        if (saved.played) setPlayed(new Date(`${saved.played}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }));
        const s = await viewer.snapshot();
        if (!stop) setSnap(s);
      } catch (e: any) {
        setError(String(e?.message ?? e).slice(0, 200));
      }
    })();
    return () => {
      stop = true;
    };
  }, [viewer, replay]);
  const all = (snap?.events ?? []) as any[];
  useEffect(() => {
    if (!replay || !snap || step >= all.length) return;
    const e = all[step];
    const wait = step === 0 ? 1500 : e.type === 'verdict' ? 3400 : e.type === 'call' ? 2200 : e.type === 'bid' ? 1500 : 700;
    const id = setTimeout(() => setStep((x) => x + 1), wait / speed);
    return () => clearTimeout(id);
  }, [replay, snap, step, speed]);

  useEffect(() => {
    if (replay) return;
    let stop = false;
    (async () => {
      viewer.fromBlock = (await publicClient.getBlockNumber()) - 9_000n;
      for (; !stop; ) {
        try {
          setSnap(await viewer.snapshot());
          setError('');
        } catch (e: any) {
          setError(String(e?.shortMessage ?? e?.message).slice(0, 200));
        }
        await new Promise((r) => setTimeout(r, 5000));
      }
    })();
    return () => {
      stop = true;
    };
  }, [viewer]);
  const players = snap?.players?.join(',') ?? '';
  useEffect(() => {
    if (!ARENA || !snap?.players?.length) return;
    publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'trustOfMany', args: [snap.players] }).then((t: any) => setTrust([...t].map(Number))).catch(() => {});
    arenaNames(snap.players).then(setArena).catch(() => {});
  }, [players]);
  const [arena, setArena] = useState<{ name: string; who?: string }[]>([]);
  const shown = replay ? all.slice(0, step) : all;
  const last: any = shown[shown.length - 1];
  const rp = useMemo(() => {
    if (!replay || !snap) return null;
    let bid: { q: number; lane: number; seat: number } | null = null;
    let round = 1;
    const strikes = snap.seats.map(() => 0);
    const lost = snap.seats.map(() => 0);
    for (const e of shown) {
      if (e.round) round = e.round;
      if (e.type === 'bid') bid = { q: e.q, lane: e.lane, seat: e.seat };
      if (e.type === 'verdict') {
        strikes[e.loser]++;
        bid = null;
      }
      if (e.type === 'surrender') lost[e.seat]++;
    }
    return { bid, round, strikes, lost };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [replay, snap, step]);
  useEventSounds(shown as any);

  const view = useMemo(() => (snap && snap.phase !== 'open' && snap.phase !== 'none' ? tableFromChain(snap) : null), [snap]);
  const names = (snap?.seats ?? []).map((_, i) => seatsMeta[i]?.name ?? ((trust[i] && arena[i]?.name) || `Seat ${i + 1}`));
  const lines = useMemo(() => commentary(shown, -1, names).reverse(), [shown.length, seatsMeta, arena, trust]);
  const txs = useMemo(() => shown.map((e: any) => e.tx).reverse(), [shown.length]);
  const spotted = (snap?.events ?? []).filter((e: any) => e.type === 'spotted').map((e: any, i: number) => ({ key: `sp${i}`, seat: e.seat, pos: { r: e.row - 1, c: e.col - 1 }, label: `spotted ${e.seat + 1}.${e.boat + 1}` }));
  const lastCall: any = [...shown].reverse().find((e: any) => e.type === 'call');

  useWorldScene(
    replay
      ? {
          pose: 'watch',
          table: view,
          me: -1,
          highlightLane: last?.type === 'verdict' || last?.type === 'call' ? last.lane : rp?.bid?.lane ?? null,
          sweepLane: last?.type === 'call' ? last.lane : null,
          stamp: last?.type === 'verdict' ? (last.pass ? 'PASS' : 'SEIZED') : null,
          spotted: [],
        }
      : { pose: 'watch', table: view, me: -1, highlightLane: snap?.bid?.lane ?? null, spotted: spotted.map((s: any) => ({ seat: s.seat, boat: 0, r: s.pos.r, c: s.pos.c })), sweepLane: snap?.phase === 'awaiting' ? lastCall?.lane ?? null : null },
    [view, snap?.bid?.lane, snap?.phase, spotted.length, step],
  );
  const HUES = ['#d4b26a', '#8fb8e3', '#c79be0', '#8fe3b4'];
  return (
    <div className={`board watch ${(replay ? !!snap && step >= all.length : snap?.phase === 'finished') ? 'over' : ''}`} id="watch">
      <header className="b-top">
        <div className="b-title">
          <button className="b-leave" onClick={onExit}>◂ Leave</button>
          <div>
            <span className="eyebrow">{replay ? `Replay${played ? ` · ${played}` : ''}` : snap?.phase === 'finished' ? 'Replay' : '● Live'} · spectator</span>
            <div className="mono-meta dim">
              <a href={`https://sepolia.etherscan.io/address/${table}`} target="_blank" rel="noreferrer">{table.slice(0, 8)}…{table.slice(-4)} ↗</a> · public state only
            </div>
            <FairBadge table={table} phase={snap?.phase} />
          </div>
        </div>
        {(() => {
          const bid = replay ? rp?.bid ?? null : snap?.bid ?? null;
          const over = replay ? !!snap && step >= all.length : snap?.phase === 'finished';
          return (
            <div className={`bidplate ${bid ? 'live' : ''}`} key={`${bid?.q}-${bid?.lane}`}>
              <Corners />
              <span className="cap">Standing bid</span>
              <b>{bid ? <><span className="roll">{bid.q}</span> in <em className="roll late">{laneLabel(bid.lane)}</em></> : over ? 'Table over' : 'Open water'}</b>
              <div className="plate-foot">
                <span>Round <b>{(replay ? rp?.round : snap?.round) ?? '—'}</b></span>
                <span className="by">{bid ? names[bid.seat] ?? `Seat ${bid.seat + 1}` : snap ? (replay ? `${step} of ${all.length} events` : snap.phase) : 'Loading'}</span>
              </div>
            </div>
          );
        })()}
        <div className="b-turn">
          <button className="b-leave" onClick={() => { setMuted(!muted); setM(!muted); }}>{muted ? 'Sound off' : 'Sound on'}</button>
          {replay && <button className="b-leave" title="Replay speed" onClick={() => setSpeed((x) => (x === 1 ? 2 : x === 2 ? 4 : 1))}>Speed {speed}×</button>}
          <button className="b-leave" onClick={() => navigator.clipboard?.writeText(location.href)}>Copy link</button>
        </div>
      </header>

      <aside className="b-left">
        {(snap?.seats ?? []).map((s, i) => (
          <div key={i} className={`rival ${!replay && i === snap!.toAct && snap!.phase === 'bidding' ? 'acting' : ''} ${(replay ? shown.some((e: any) => e.type === 'out' && e.seat === i) : s.out) ? 'out' : ''}`}>
            <Corners />
            <Portrait who={seatsMeta[i]?.who ?? (trust[i] ? arena[i]?.who : undefined) ?? (trust[i] === 4 ? 'colonel' : trust[i] ? ['runner', 'fence', 'clerk'][i % 3] : ['captain', 'fence', 'runner', 'clerk'][i % 4])} hue={HUES[i % 4]} size={64} />
            <div className="rv-body">
              <b>{names[i]}</b>
              {seatsMeta[i] && !trust[i] ? <span className="tag">{seatsMeta[i].who === 'captain' ? 'Player' : 'Bot'}</span> : trust[i] ? <span className={`trust t${trust[i]}`}>{TRUST[trust[i]]}</span> : <span className="tag">Player</span>}
              <div className="pips">{(replay && rp ? s.alive.map((_, k) => k < s.alive.length - rp.lost[i]) : s.alive).map((a, k) => <i key={k} className={a ? 'on' : ''} />)}</div>
              <div className="rv-row">
                <span className="strikes">{[0, 1].map((k) => <i key={k} className={k < (replay && rp ? rp.strikes[i] : s.strikes) ? 'hit' : ''} />)}</span>
                {!replay && <span className="hint">Salvage {snap!.salvage[i]}</span>}
              </div>
            </div>
          </div>
        ))}
        {!view && <div className="rival"><Corners /><div /><div className="rv-body"><b>Lobby</b><span className="hint">{snap?.joined ?? 0} of {snap?.totalSeats ?? '?'} seats taken</span></div></div>}
      </aside>

      <aside className="b-right open">
        <div className="caselog">
          <Corners />
          <span className="cap">The caster</span>
          {error && <p className="error">{error}</p>}
          <ul className="log caster" id="caster">
            {lines.map((l, i) => (
              <li key={i}>
                {l}
                {txs[i] && <> <a className="tx" href={`https://sepolia.etherscan.io/tx/${txs[i]}`} target="_blank" rel="noreferrer">tx ↗</a></>}
              </li>
            ))}
          </ul>
          {replay && snap && step >= all.length && <button className="btn gold small" onClick={() => setStep(0)}>Replay again</button>}
        </div>
      </aside>

      {snap?.phase === 'finished' && (!replay || step >= all.length) && (
        <footer className="b-bottom watch-final">
          {(() => {
            const w = snap.seats.findIndex((s) => s.team === snap.winnerTeam);
            const sweeps = all.filter((e: any) => e.type === 'verdict');
            return (
              <div className="watch-proof">
                <b>{snap.winnerTeam === 255 ? 'The rounds ran out.' : `${names[w] ?? `Seat ${w + 1}`} takes the strait.`}</b>
                <span>
                  {sweeps.length} sweep{sweeps.length === 1 ? '' : 's'}, each counted by the contract over encrypted boats. Only the verdict was ever opened:
                </span>
                <ol>
                  {sweeps.map((e: any, k: number) => (
                    <li key={k}>
                      R{e.round} · {laneLabel(e.lane)} · <em className={e.pass ? 'pass' : 'seized'}>{e.pass ? 'PASS' : 'SEIZED'}</em>
                      {e.tx && <> · <a href={`https://sepolia.etherscan.io/tx/${e.tx}`} target="_blank" rel="noreferrer">tx ↗</a></>}
                    </li>
                  ))}
                </ol>
                <FogLift table={table} snap={snap} names={names} />
                {replay && <button className="btn ghost small proof-again" onClick={() => setStep(0)}>Replay again</button>}
              </div>
            );
          })()}
        </footer>
      )}
    </div>
  );
}
