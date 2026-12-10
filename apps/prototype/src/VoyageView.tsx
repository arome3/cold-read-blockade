import { useState } from 'react';
import {
  ACTS,
  BoatClass,
  CLASS_INFO,
  PAGES,
  ROUTE,
  SCENES,
  StopKind,
  Table,
  Voyage,
  aliveFleet,
  chooseStop,
  createVoyage,
  deal,
  finishTable,
  habitText,
  harbourRansom,
  informant,
  leaveStop,
  marketBuy,
  pickReward,
  tableFor,
  takeDeal,
  type VoyageOp,
  type VoyageTranscript,
  replayVoyage,
  voyageScore,
} from '@blockade/engine';
import { toHex } from 'viem';
import TableView from './TableView';
import { BoatArt, Corners } from './art';
import { CLASS_GLYPH, Pace, safeStore } from './lib';

const STOP_LABEL: Record<StopKind, string> = {
  patrol: 'Patrol table',
  informant: 'Informant',
  cove: "Smugglers' cove",
  market: 'Market',
  harbour: 'Harbour',
  boss: 'Boss',
};
const STOP_HINT: Record<StopKind, string> = {
  patrol: 'A table against the Runner and a patrol captain.',
  informant: "Spend a crate to learn the next boss's habit, or to carry an extra ping.",
  cove: 'Three rounds, three hidden coves, nothing seized. Keep what you find.',
  market: 'Replace a lost boat, refit a class, or cool a boat for the next table.',
  harbour: 'Ransom a seized boat for two crates.',
  boss: 'A deal, then the boss table.',
};
const REWARD_LABEL: Record<string, string> = {
  crate: 'A crate',
  ping: 'A ping token for the next tables',
  'heat-sink': 'A heat sink: a boat ignores its first heat next table',
  refit: 'A free class refit at the next market',
  trait: 'A trait for one of your boats',
};

interface Props {
  playerName: string;
  fleet: { name: string; cls: BoatClass }[];
  pace: Pace;
  showOdds: boolean;
  daily?: string;
  onExit: () => void;
}

const KEY = 'blockade.voyage.v1';
const KEY_T = 'blockade.voyage.transcript.v1';

export default function VoyageView({ playerName, fleet, pace, showOdds, daily, onExit }: Props) {
  const [v, setV] = useState<Voyage>(() => {
    const saved = safeStore<Voyage>(KEY);
    if (saved && !daily && saved.status !== 'cleared' && saved.status !== 'lost') return saved;
    return createVoyage({ seed: daily ? undefined : Math.floor(Math.random() * 1e9), daily, fleet });
  });
  // every choice and every table, so the run can be replayed and recorded on chain
  const [tr, setTr] = useState<VoyageTranscript>(() => {
    const saved = safeStore<VoyageTranscript>(KEY_T);
    if (saved && saved.seed === v.seed && !daily) return saved;
    return { version: 1, player: playerName, seed: v.seed, daily, fleet: v.fleet.map((b) => ({ name: b.name, cls: b.cls })), ops: [] };
  });
  const [chain, setChain] = useState('');
  const [atTable, setAtTable] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [boatPick, setBoatPick] = useState<string>(aliveFleet(v)[0]?.name ?? '');
  const [refitCls, setRefitCls] = useState<BoatClass>('skiff');

  const update = (fn: (x: Voyage) => Voyage, op?: VoyageOp) => {
    try {
      const n = fn(v);
      setV(n);
      safeStore(KEY, n);
      if (op) {
        const t2 = { ...tr, ops: [...tr.ops, op] };
        setTr(t2);
        safeStore(KEY_T, t2);
      }
      setErr(null);
      if (!aliveFleet(n).some((b) => b.name === boatPick)) setBoatPick(aliveFleet(n)[0]?.name ?? '');
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const plan = tableFor(v, playerName);
  if (atTable && plan) {
    const bossSeat = v.stop === 'boss' ? 2 : -1;
    const habits = bossSeat > 0 && v.known[v.act] ? { [bossSeat]: habitText[v.habits[v.act]] } : {};
    return (
      <TableView
        plan={plan}
        pace={pace}
        showOdds={showOdds}
        humanFalseRate={v.record.called ? v.record.false / v.record.called : undefined}
        habits={habits}
        onExit={() => setAtTable(false)}
        onFinish={(t: Table) => {
          setAtTable(false);
          update((x) => finishTable(x, t), { op: 'table', actions: t.actions });
        }}
      />
    );
  }

  /** Replay the transcript here first (the logbook replays it again for everyone), then record it. */
  async function recordOnChain() {
    const r = replayVoyage(tr);
    if (!r.ok || r.score !== voyageScore(v)) {
      setChain(`This run cannot be recorded: its transcript does not replay (${r.problems[0] ?? 'score differs'}). Runs started before the logbook existed are not recorded.`);
      return;
    }
    try {
      setChain('Recording on Sepolia…');
      const { sponsoredWallet, sendTx } = await import('./chain/fhe');
      const { playerKey } = await import('./chain/game');
      const { VOYAGEBOOK, VOYAGEBOOK_ABI, dayOf } = await import('./chain/logbook');
      const w = await sponsoredWallet(playerKey());
      const status = v.status === 'cleared' ? 1 : 2;
      const rc = await sendTx(w, VOYAGEBOOK, VOYAGEBOOK_ABI, 'record', [daily ? dayOf(daily) : 0, tr.seed, r.score, status, toHex(JSON.stringify(tr))]);
      setChain(`Recorded in block ${rc.blockNumber}: score ${r.score}, ${r.tables} tables, transcript ${JSON.stringify(tr).length} bytes. It is on the logbook.`);
    } catch (e: any) {
      setChain(`Recording failed: ${String(e?.shortMessage ?? e?.message).slice(0, 200)}`);
    }
  }

  const sceneKind = v.stop ?? 'patrol';
  const scene = SCENES[sceneKind]?.[v.act] ?? '';
  const ending = v.status === 'cleared' || v.status === 'lost' ? v.log[v.log.length - 1] : null;

  return (
    <div>
      <div className="topbar table-head">
        <div>
          <p className="eyebrow">{daily ? `Daily strait · ${daily}` : 'The campaign'}</p>
          <h1 className="display">Act {v.act + 1}: <em>{ACTS[v.act].name}</em></h1>
          <div className="dim mono-meta">The voyage · twelve stops · three bosses</div>
        </div>
        <div className="row">
          
        </div>
      </div>

      <div className="vy-hud">
        <div className="stat"><span>Crates</span><b>{v.crates}</b></div>
        <div className="stat"><span>Boats</span><b>{aliveFleet(v).length}</b></div>
        <div className="stat"><span>Ping tokens</span><b>{v.pingTokens}</b></div>
        <div className="stat"><span>Pages</span><b>{v.pages.length}<small>/{PAGES.length}</small></b></div>
        <div className="stat"><span>Called bids that were lies</span><b>{v.record.called ? Math.round((100 * v.record.false) / v.record.called) : 0}%</b></div>
        <div className="vy-fleet">
          {v.fleet.map((b) => (
            <span key={b.name} className={`vy-boat ${b.alive ? '' : 'lost'}`} title={`${CLASS_INFO[b.cls].label}${b.trait ? ` · ${b.trait}` : ''}${b.quietNext ? ' · cooled' : ''}`}>
              <BoatArt cls={b.cls} size={44} />
              <b>{b.name}</b>
              <small>{!b.alive ? 'Seized' : b.trait ?? CLASS_INFO[b.cls].label}</small>
            </span>
          ))}
        </div>
      </div>

      <div className="vy-grid">
      <section className="panel vy-map">
        <Corners />
        <span className="cap">Route · three acts to the city gate</span>
        {ACTS.map((a, ai) => (
          <div key={a.name} className={`vy-act ${ai === v.act ? 'now' : ai < v.act ? 'past' : ''}`}>
            <div className="vy-actname"><b>Act {ai + 1}</b><span>{a.name}</span></div>
            <div className="vy-track">
              {ROUTE.map((opts, si) => {
                const current = ai === v.act && si === v.step;
                const done = ai < v.act || (ai === v.act && si < v.step);
                const boss = opts[0] === 'boss';
                return (
                  <div key={si} className={`vy-node ${current ? 'current' : ''} ${done ? 'done' : ''} ${boss ? 'boss' : ''}`}>
                    <i />
                    <span>{boss ? a.bossName : opts.map((o) => STOP_LABEL[o]).join(' / ')}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </section>

      <section className="panel vy-stop">
        <Corners />
        {ending ? (
          <>
            <h3>{v.status === 'cleared' ? 'Through the gate' : 'The end of the run'}</h3>
            <p className="scene">{ending}</p>
            <p className="muted">{v.status === 'cleared' ? `Delivered: ${v.crates} crates.` : ''} Pages found: {v.pages.length} of {PAGES.length}.</p>
            {v.pages.length > 0 && (
              <div style={{ display: 'grid', gap: 6, margin: '10px 0' }}>
                {v.pages.map((p) => <div key={p} className="muted" style={{ fontSize: 13 }}>{PAGES[p]}</div>)}
              </div>
            )}
            <p className="muted">Score {voyageScore(v)}.</p>
            <div className="row">
              <button className="btn" id="record-voyage" disabled={!!chain && !/failed|not/.test(chain)} onClick={() => recordOnChain()}>{chain === 'Recording on Sepolia…' ? 'Recording…' : 'Record this run on Sepolia'}</button>
              <button className="btn primary" onClick={() => { safeStore(KEY, null as unknown as Voyage); safeStore(KEY_T, null as unknown as VoyageTranscript); onExit(); }}>New voyage</button>
            </div>
            {chain && <p className="muted" id="record-status">{chain}</p>}
          </>
        ) : v.status === 'route' ? (
          <>
            <h3>A fork in the route</h3>
            <div className="modes" style={{ margin: 0 }}>
              {ROUTE[v.step].map((o) => (
                <button key={o} className="mode" onClick={() => update((x) => chooseStop(x, o), { op: 'choose', kind: o })}>
                  <b>{STOP_LABEL[o]}</b>
                  <span>{STOP_HINT[o]}</span>
                </button>
              ))}
            </div>
          </>
        ) : v.status === 'reward' ? (
          <>
            <h3>Spoils</h3>
            <p className="muted">Pick one.</p>
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="dim">For boat:</span>
              <select value={boatPick} onChange={(e) => setBoatPick(e.target.value)} style={{ width: 'auto' }}>
                {aliveFleet(v).map((b) => <option key={b.name}>{b.name}</option>)}
              </select>
            </div>
            <div className="modes" style={{ margin: 0 }}>
              {v.rewardOptions.map((r) => (
                <button key={r} className="mode" onClick={() => update((x) => pickReward(x, r, boatPick), { op: 'reward', r, boat: boatPick })}>
                  <b>{r}</b>
                  <span>{REWARD_LABEL[r]}</span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <h3>{STOP_LABEL[sceneKind]}{v.stop === 'boss' ? ` · ${ACTS[v.act].bossName}` : ''}</h3>
            <p className="scene">{scene}</p>
            {v.stop === 'boss' && (
              <>
                <p className="muted">{v.known[v.act] ? `Known habit: ${habitText[v.habits[v.act]]}` : 'You do not know this boss’s habit.'}</p>
                {!v.dealTaken[v.act] && (
                  <div className="panel" style={{ padding: 10, marginBottom: 10 }}>
                    <div className="muted">{deal(v).text}</div>
                    <button className="btn small" style={{ marginTop: 8 }} onClick={() => update(takeDeal, { op: 'deal' })}>Take the deal</button>
                  </div>
                )}
              </>
            )}
            {plan && (
              <div className="row">
                <button className="btn gold" onClick={() => setAtTable(true)}>Sail into the table</button>
                <span className="dim">{plan.title}</span>
              </div>
            )}
            {v.stop === 'informant' && (
              <div className="row">
                <button className="btn" onClick={() => update((x) => informant(x, 'habit'), { op: 'informant', choice: 'habit' })}>Learn {ACTS[v.act].bossName}’s habit ({v.freeInformant ? 'free' : '1 crate'})</button>
                <button className="btn" onClick={() => update((x) => informant(x, 'ping'), { op: 'informant', choice: 'ping' })}>Carry an extra ping ({v.freeInformant ? 'free' : '1 crate'})</button>
                <button className="btn ghost" onClick={() => update(leaveStop, { op: 'leave' })}>Move on</button>
              </div>
            )}
            {v.stop === 'market' && (
              <div style={{ display: 'grid', gap: 8 }}>
                <div className="row">
                  <button className="btn" disabled={!v.fleet.some((b) => !b.alive)} onClick={() => update((x) => marketBuy(x, 'replace'), { op: 'market', item: 'replace' })}>Replace a lost boat with a skiff (2 crates)</button>
                </div>
                <div className="row">
                  <select value={boatPick} onChange={(e) => setBoatPick(e.target.value)} style={{ width: 'auto' }}>
                    {aliveFleet(v).map((b) => <option key={b.name}>{b.name}</option>)}
                  </select>
                  <select value={refitCls} onChange={(e) => setRefitCls(e.target.value as BoatClass)} style={{ width: 'auto' }}>
                    {(['skiff', 'freighter', 'ghost', 'runner'] as BoatClass[]).map((c) => <option key={c} value={c}>{CLASS_INFO[c].label}</option>)}
                  </select>
                  <button className="btn" onClick={() => update((x) => marketBuy(x, 'refit', boatPick, refitCls), { op: 'market', item: 'refit', boat: boatPick, cls: refitCls })}>Refit (1 crate)</button>
                  <button className="btn" onClick={() => update((x) => marketBuy(x, 'cool', boatPick), { op: 'market', item: 'cool', boat: boatPick })}>Cool for next table (1 crate)</button>
                </div>
                <div><button className="btn ghost" onClick={() => update(leaveStop, { op: 'leave' })}>Move on</button></div>
              </div>
            )}
            {v.stop === 'harbour' && (
              <div className="row">
                {v.fleet.filter((b) => !b.alive).map((b) => (
                  <button key={b.name} className="btn" onClick={() => update((x) => harbourRansom(x, b.name), { op: 'harbour', boat: b.name })}>Ransom {b.name} (2 crates)</button>
                ))}
                {!v.fleet.some((b) => !b.alive) && <span className="dim">Nothing of yours is in the impound.</span>}
                <button className="btn ghost" onClick={() => update(leaveStop, { op: 'leave' })}>Move on</button>
              </div>
            )}
          </>
        )}
        {err && <div className="error">{err}</div>}
        {v.log.length > 0 && !ending && (
          <div className="dim" style={{ marginTop: 12, fontSize: 12 }}>Last: {v.log[v.log.length - 1]}</div>
        )}
      </section>
      </div>
    </div>
  );
}
