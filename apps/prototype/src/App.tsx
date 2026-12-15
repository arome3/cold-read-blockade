import { useEffect, useRef, useState } from 'react';
import { BoatClass, CLASS_INFO, POLICIES, validateFleet } from '@blockade/engine';
import ChainTable from './chain/ChainTable';
import Leaderboard from './chain/Leaderboard';
import Logbook from './chain/LogbookView';
import MarketView from './chain/MarketView';
import Watch, { REPLAY_TABLE } from './chain/Watch';
import World from './World';
import { BoatArt, CardArt, Corners } from './art';
import { publicClient } from './chain/fhe';
import { isMuted, isMusicOn, isSeaOn, play, setMuted, setMusic, setMusicOn, setSeaOn, startAmbience, unlockAudio } from './sound';
import { type Pose, world } from './worldState';
import TableView, { TablePlanLite } from './TableView';
import VoyageView from './VoyageView';
import Select from './Select';
import { CLASS_GLYPH, PACES, Pace, safeStore } from './lib';

type Screen = 'home' | 'learn' | 'quick' | 'crew' | 'voyage' | 'daily' | 'rules' | 'chain' | 'ladder' | 'watch' | 'market' | 'logbook' | 'fleet';

const DEFAULT_FLEET = [
  { name: 'Marlin', cls: 'skiff' as BoatClass },
  { name: 'Heron', cls: 'freighter' as BoatClass },
  { name: 'Wisp', cls: 'ghost' as BoatClass },
  { name: 'Dart', cls: 'runner' as BoatClass },
];

const RUNNER_FLEET = [
  { name: 'Debt', cls: 'runner' as BoatClass },
  { name: 'Excuse', cls: 'skiff' as BoatClass },
  { name: 'Alibi', cls: 'skiff' as BoatClass },
  { name: 'Spare', cls: 'skiff' as BoatClass },
];

function quickPlan(fleet: typeof DEFAULT_FLEET, name: string): TablePlanLite {
  return {
    title: 'Quick table',
    seed: Math.floor(Math.random() * 1e9),
    settings: { strikes: 3 }, // three lost sweeps, not two: one misread should not end your night
    policies: { 1: POLICIES.runner, 2: POLICIES.fence },
    seats: [
      { name, kind: 'human', fleet },
      { name: 'The Runner', kind: 'bot', fleet: RUNNER_FLEET, policy: 'runner' },
      {
        name: 'The Fence',
        kind: 'bot',
        policy: 'fence',
        mods: { freeExtraMove: true },
        fleet: [
          { name: 'Quickfinger', cls: 'runner' },
          { name: 'Nobody', cls: 'ghost' },
          { name: 'Velvet', cls: 'skiff' },
          { name: 'Pawn', cls: 'skiff' },
        ],
      },
    ],
  };
}

/**
 * The first crossing: a fixed table so Mara's lesson always works. Row B holds 5 hulls (your 3 make "3 in B"
 * safe, the Runner's "4 in B" is true); column 4 holds 2 (your Dart and the Fence's Pawn), so the Fence's "5 in 4"
 * stays a lie whatever you move (checked against every move combination). Dart starts in column 4 so the lesson's
 * move takes a hull out of the called lane; a cove waits at D3, one step away.
 */
function tutorialPlan(name: string): TablePlanLite {
  const at = (r: number, c: number) => ({ r, c });
  return {
    title: 'First crossing · with Mara',
    seed: 20261208,
    tutorial: true,
    settings: { sides: false, orders: false, coves: 1, reefs: 1 },
    coves: [at(3, 2)],
    reefs: [at(0, 0)],
    policies: { 1: POLICIES.runner, 2: POLICIES.fence },
    seats: [
      { name, kind: 'human', fleet: DEFAULT_FLEET, assignment: [0, 1, 2, 3], placement: [at(1, 0), at(1, 2), at(0, 3), at(3, 3)] },
      { name: 'The Runner', kind: 'bot', policy: 'runner', fleet: RUNNER_FLEET, assignment: [0, 1, 2, 3], placement: [at(2, 0), at(1, 1), at(3, 2), at(2, 1)] },
      {
        name: 'The Fence',
        kind: 'bot',
        policy: 'fence',
        assignment: [0, 1, 2, 3],
        placement: [at(0, 1), at(2, 3), at(3, 0), at(1, 3)],
        fleet: [
          { name: 'Quickfinger', cls: 'runner' },
          { name: 'Nobody', cls: 'ghost' },
          { name: 'Velvet', cls: 'skiff' },
          { name: 'Pawn', cls: 'skiff' },
        ],
      },
    ],
  };
}

function crewPlan(fleet: typeof DEFAULT_FLEET, name: string): TablePlanLite {
  return {
    title: 'Crew table · you and Mara against the Colonel',
    seed: Math.floor(Math.random() * 1e9),
    settings: { crew: true },
    policies: { 1: { ...POLICIES.runner, id: 'runner', callBias: 0.05 }, 2: POLICIES.colonel },
    seats: [
      { name, kind: 'human', team: 0, fleet },
      { name: 'Mara', kind: 'bot', team: 0, fleet: RUNNER_FLEET.map((b, i) => ({ ...b, name: ['Kestrel', 'Lark', 'Finch', 'Wren'][i] })), policy: 'runner' },
      {
        name: 'The Colonel',
        kind: 'bot',
        team: 1,
        policy: 'colonel',
        mods: { pingEveryRound: true, extraPings: 1 },
        fleet: [
          { name: 'Bastion', cls: 'freighter' },
          { name: 'Order', cls: 'skiff' },
          { name: 'Decree', cls: 'skiff' },
          { name: 'Curfew', cls: 'skiff' },
        ],
      },
    ],
  };
}

export default function App() {
  const replayParam = new URLSearchParams(location.search).get('replay');
  const watchParam = new URLSearchParams(location.search).get('watch') ?? replayParam;
  const [screen, setScreen] = useState<Screen>(watchParam ? 'watch' : 'home');
  const [watching, setWatching] = useState<string>(watchParam ?? '');
  const [replaying, setReplaying] = useState(!!replayParam);
  const watch = (t: string, replay = false) => { setWatching(t); setReplaying(replay); history.replaceState(null, '', `?${replay ? 'replay' : 'watch'}=${t}`); setScreen('watch'); };
  const replayFinished = () => watch(REPLAY_TABLE, true);
  const [pace, setPace] = useState<Pace>(() => safeStore<Pace>('blockade.pace') ?? 'instant');
  const [showOdds, setShowOdds] = useState<boolean>(() => safeStore<boolean>('blockade.odds') ?? false);
  const [name, setName] = useState<string>(() => safeStore<string>('blockade.name') ?? 'You');
  const [fleet, setFleet] = useState(() => safeStore<typeof DEFAULT_FLEET>('blockade.fleet') ?? DEFAULT_FLEET);
  const [plan, setPlan] = useState<TablePlanLite | null>(null);
  const fleetError = validateFleet(fleet.map((f) => f.cls));
  const [intro, setIntro] = useState(() => !watchParam && !location.search.includes('table=') && !location.search.includes('stake=') && sessionStorage.getItem('blockade.intro') !== '1');
  const [muted, setM] = useState(isMuted());

  const setPaceStored = (p: Pace) => { setPace(p); safeStore('blockade.pace', p); };
  const setOddsStored = (o: boolean) => { setShowOdds(o); safeStore('blockade.odds', o); };
  const setFleetStored = (f: typeof DEFAULT_FLEET) => { setFleet(f); safeStore('blockade.fleet', f); };
  const today = new Date().toISOString().slice(0, 10);
  // links to a Sepolia table go straight to it
  useEffect(() => {
    if (location.search.includes('table=') || location.search.includes('stake=')) setScreen('chain');
  }, []);

  const [settings, setSettings] = useState(false);
  const go = (sc: Screen) => {
    setSettings(false);
    if (sc !== 'watch') history.replaceState(null, '', location.pathname + location.hash);
    play(sc === 'home' ? 'back' : 'whoosh');
    setScreen(sc);
    window.scrollTo({ top: 0 });
  };
  const startQuick = () => { setPlan(quickPlan(fleet, name)); go('quick'); };
  const startCrew = () => { setPlan(crewPlan(fleet, name)); go('crew'); };
  const startLearn = () => { setPlan(tutorialPlan(name)); go('learn'); };

  // the menu theme plays on the title and the main menu only; sound starts on the first click or key
  useEffect(() => {
    setMusic(intro || screen === 'home');
  }, [screen, intro]);
  useEffect(() => {
    const first = () => unlockAudio();
    window.addEventListener('pointerdown', first, { once: true });
    window.addEventListener('keydown', first, { once: true });
    return () => {
      window.removeEventListener('pointerdown', first);
      window.removeEventListener('keydown', first);
    };
  }, []);
  useEffect(() => {
    const POSE: Record<Screen, Pose> = { home: 'home', learn: 'table', quick: 'table', crew: 'table', voyage: 'voyage', daily: 'voyage', rules: 'rules', chain: 'play', ladder: 'ladder', watch: 'watch', market: 'market', logbook: 'logbook', fleet: 'fleet' };
    world.set({ pose: intro ? 'title' : POSE[screen] });
  }, [screen, intro]);
  // Esc goes back to the main menu
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && screen !== 'home' && !intro) go('home');
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });

  const SCREEN_NAME: Record<Screen, string> = { home: 'Main menu', learn: 'First crossing', quick: 'Quick table', crew: 'Crew table', voyage: 'The voyage', daily: 'Daily strait', rules: 'Rules', chain: 'Sepolia', ladder: 'The ladder', watch: 'Spectator', market: 'The market', logbook: 'The logbook', fleet: 'Your fleet' };
  const header = (
    <nav className="topnav">
      <button className="tn-brand" onClick={() => go('home')} aria-label="Main menu">
        <Diamond />
        <span>Cold Read</span>
      </button>
      <span className="tn-crumb"><span>Main menu</span><i>/</i><b>{SCREEN_NAME[screen]}</b></span>
      <div className="tn-right">
        <button className="tn-btn" onClick={() => { setMuted(!muted); setM(!muted); }}>{muted ? 'Sound off' : 'Sound on'}</button>
        <div className="settings">
          <button className="tn-btn" onClick={() => setSettings((x) => !x)} aria-expanded={settings}>Settings</button>
          {settings && <SettingsPop pace={pace} setPace={setPaceStored} showOdds={showOdds} setOdds={setOddsStored} />}
        </div>
        <button className="tn-btn back" onClick={() => go('home')}>◂ Menu <kbd>Esc</kbd></button>
      </div>
    </nav>
  );

  let body: JSX.Element;
  if ((screen === 'quick' || screen === 'crew' || screen === 'learn') && plan) {
    body = <TableView key={plan.seed} plan={plan} pace={pace} showOdds={showOdds} onExit={() => go('home')} onFinish={() => go('home')} />;
  } else if (screen === 'voyage' || screen === 'daily') {
    body = <VoyageView key={screen} playerName={name} fleet={fleet} pace={pace} showOdds={showOdds} daily={screen === 'daily' ? today : undefined} onExit={() => go('home')} />;
  } else if (screen === 'chain') {
    body = <ChainTable onExit={() => go('home')} onReplay={replayFinished} />;
  } else if (screen === 'market') {
    body = <MarketView onExit={() => go('home')} />;
  } else if (screen === 'logbook') {
    body = <Logbook onExit={() => go('home')} />;
  } else if (screen === 'ladder') {
    body = <Leaderboard onExit={() => go('home')} onWatch={watch} />;
  } else if (screen === 'watch' && watching) {
    body = <Watch key={`${watching}-${replaying}`} table={watching as any} replay={replaying} onExit={() => go('home')} />;
  } else if (screen === 'rules') {
    body = <Rules onBack={() => go('home')} />;
  } else if (screen === 'fleet') {
    body = (
      <div className="fleet-screen">
        <header className="page-head">
          <p className="eyebrow">Your fleet</p>
          <h1 className="display">Name your <em>boats</em></h1>
          <p className="lead">Rivals know your fleet's make-up, never which boat is which. Practice tables and the voyage sail this fleet.</p>
        </header>
        <div className="panel stack">
          <Corners />
          <label className="field"><span className="cap">Captain</span><input type="text" value={name} onChange={(e) => { setName(e.target.value); safeStore('blockade.name', e.target.value); }} /></label>
          <div className="fleet-cards">
            {fleet.map((b, i) => (
              <div key={i} className="fleet-slot">
                <CardArt cls={b.cls} />
                <input type="text" value={b.name} onChange={(e) => setFleetStored(fleet.map((x, j) => (j === i ? { ...x, name: e.target.value || `Boat ${i + 1}` } : x)))} />
                <Select ariaLabel="Boat class" wide value={b.cls} options={(['skiff', 'freighter', 'ghost', 'runner'] as BoatClass[]).map((c) => ({ value: c, label: CLASS_INFO[c].label }))} onChange={(c) => setFleetStored(fleet.map((x, j) => (j === i ? { ...x, cls: c } : x)))} />
              </div>
            ))}
          </div>
          {fleetError && <div className="error">{fleetError}</div>}
          <p className="hint">◆ Skiff counts 1 hull · ■ Freighter counts 2 · ◇ Ghost counts 0 and slips past reefs · ▲ Runner counts 1 and moves 2.</p>
        </div>
      </div>
    );
  } else {
    body = (
      <MainMenu
        today={today}
        fleetOk={!fleetError}
        onGo={(k) => {
          if (k === 'learn') startLearn();
          else if (k === 'quick') startQuick();
          else if (k === 'crew') startCrew();
          else go(k as Screen);
        }}
        onWatch={watch}
        onReplay={replayFinished}
      />
    );
  }
  return (
    <>
      <World />
      {intro ? (
        <Intro
          onDone={() => {
            startAmbience();
            play('whoosh');
            try { sessionStorage.setItem('blockade.intro', '1'); } catch {}
            setIntro(false);
          }}
        />
      ) : (
        <div className="app" data-screen={screen} key={screen}>
          {screen !== 'home' && header}
          {body}
        </div>
      )}
    </>
  );
}

function Diamond() {
  return (
    <svg viewBox="0 0 32 32" className="diamond" aria-hidden>
      <path d="M16 2.5 29.5 16 16 29.5 2.5 16Z" fill="none" stroke="var(--brass)" strokeWidth="1.2" />
      <path d="M16 8.5 23.5 16 16 23.5 8.5 16Z" fill="none" stroke="rgba(242,239,232,.35)" strokeWidth="0.8" />
      <path d="M9 16h14" stroke="var(--ink)" strokeWidth="1" />
      <circle cx="16" cy="16" r="1.6" fill="var(--brass-2)" />
    </svg>
  );
}

function SettingsPop({ pace, setPace, showOdds, setOdds }: { pace: Pace; setPace: (p: Pace) => void; showOdds: boolean; setOdds: (o: boolean) => void }) {
  return (
    <div className="settings-pop">
      <span className="cap">Practice tables</span>
      <label style={{ display: 'grid', gap: 6 }}>
        Pace
        <Select ariaLabel="Pace" wide value={pace} options={(Object.keys(PACES) as Pace[]).map((p) => ({ value: p, label: PACES[p].label }))} onChange={setPace} />
        <span className="dim" style={{ fontSize: 11.5 }}>{PACES[pace].note}</span>
      </label>
      <label><input type="checkbox" checked={showOdds} onChange={(e) => setOdds(e.target.checked)} /> Show the odds of each bid</label>
      <span className="cap" style={{ marginTop: 6 }}>Sound</span>
      <AudioSwitches />
    </div>
  );
}

/** Music and sea switches, each remembered in this browser. */
function AudioSwitches({ className = '' }: { className?: string }) {
  const [music, setMu] = useState(isMusicOn());
  const [sea, setSe] = useState(isSeaOn());
  return (
    <div className={`audio-switches ${className}`}>
      <button className={`tn-btn ${music ? '' : 'off'}`} aria-pressed={music} onClick={() => { setMusicOn(!music); setMu(!music); }}>Music {music ? 'on' : 'off'}</button>
      <button className={`tn-btn ${sea ? '' : 'off'}`} aria-pressed={sea} onClick={() => { setSeaOn(!sea); setSe(!sea); }}>Sea {sea ? 'on' : 'off'}</button>
    </div>
  );
}

/** The title: black, the lighthouse finds you, the name builds, then you set sail. */
function Intro({ onDone }: { onDone: () => void }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setReady(true), 1600);
    const k = () => onDone();
    window.addEventListener('keydown', k);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', k);
    };
  }, []);
  return (
    <div className="intro" onClick={onDone} role="button" aria-label="Set sail">
      <div className="intro-black" />
      <div className="intro-logo">
        <span className="il-top">Encrypted bluffing at sea</span>
        <h1 className="il-title">{'COLD READ'.split('').map((c, i) => <span key={i} style={{ animationDelay: `${0.5 + i * 0.07}s` }}>{c === ' ' ? ' ' : c}</span>)}</h1>
        <div className="il-rule"><i /><b>Blockade</b><i /></div>
      </div>
      <div className={`intro-press ${ready ? 'on' : ''}`}>{matchMedia('(pointer: coarse)').matches ? 'Tap to set sail' : 'Press any key to set sail'}</div>
      <div className="intro-foot">Zama FHEVM · Sepolia · Phala TDX<br /><span className="disclaimer">This project is not audited, endorsed or operated by Zama. Use at your own risk.</span></div>
    </div>
  );
}

interface MenuItem {
  k: string;
  label: string;
  pose: Pose;
  title: string;
  desc: string;
  tags?: string[];
  sub?: { k: string; label: string; note: string }[];
}

function MainMenu({ today, fleetOk, onGo, onWatch, onReplay }: { today: string; fleetOk: boolean; onGo: (k: string) => void; onWatch: (t: string) => void; onReplay: () => void }) {
  const ITEMS: MenuItem[] = [
    { k: 'chain', label: 'Play on Sepolia', pose: 'play', title: 'Take a seat', desc: 'Real tables on Ethereum Sepolia. Your boats are encrypted in your browser and the contract counts them without ever seeing them. Gas is on the house.', tags: ['Bots', 'House · TDX', 'Ranked', 'Stakes', 'Friends'] },
    {
      k: 'practice', label: 'Practice', pose: 'practice', title: 'Learn the water', desc: 'The same rules in your browser, instantly. No chain, no waiting.',
      sub: [
        { k: 'learn', label: 'First crossing', note: 'Guided · 2 min' },
        { k: 'voyage', label: 'The voyage', note: 'Twelve stops, three bosses' },
        { k: 'daily', label: 'Daily strait', note: today },
        { k: 'quick', label: 'Quick table', note: 'The Runner and the Fence' },
        { k: 'crew', label: 'Crew table', note: 'You and Mara vs the Colonel' },
      ],
    },
    { k: 'ladder', label: 'Ladder', pose: 'ladder', title: 'The daily ladder', desc: 'Ranked ratings published on chain each day. Recompute them in your browser and check the hash.', tags: ['OpenSkill', 'On chain'] },
    { k: 'market', label: 'Market', pose: 'market', title: 'Sealed-bid market', desc: 'Spend Salvage on fleet finishes. Every bid is encrypted; only the winner and the price are ever opened.', tags: ['ERC-7984', 'Sealed bids'] },
    { k: 'logbook', label: 'Logbook', pose: 'logbook', title: 'The logbook', desc: 'Voyages recorded on chain, replayed move by move in your browser before they rank.', tags: ['Replayed', 'Verified'] },
    { k: 'watch', label: 'Watch', pose: 'watch', title: 'Watch a table', desc: 'Follow any Sepolia table live: only what the chain has made public, with a caster.' },
    { k: 'fleet', label: 'Fleet', pose: 'fleet', title: 'Your fleet', desc: 'Name your four boats and choose their classes.' },
    { k: 'rules', label: 'Rules', pose: 'rules', title: 'How to play', desc: 'Bluff about hulls you cannot see. The patrol counts in the dark and says one word.' },
  ];
  const fresh = !safeStore<boolean>('blockade.tutored');
  const [hot, setHot] = useState(0);
  const [open, setOpen] = useState(fresh);
  const [addr, setAddr] = useState('');
  const [block, setBlock] = useState<bigint | null>(null);
  const timer = useRef<number>();
  const item = ITEMS[hot];
  const preview = (i: number) => {
    if (i === hot) return;
    setHot(i);
    play('hover');
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => world.set({ pose: ITEMS[i].pose }), 260);
  };
  const choose = (i: number) => {
    const it = ITEMS[i];
    play('select');
    if (it.sub) return setOpen((o) => !o);
    if (it.k === 'watch') return;
    onGo(it.k);
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') preview((hot + 1) % ITEMS.length);
      if (e.key === 'ArrowUp') preview((hot + ITEMS.length - 1) % ITEMS.length);
      if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'INPUT') choose(hot);
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  useEffect(() => {
    let stop = false;
    const tick = () => publicClient.getBlockNumber().then((b) => !stop && setBlock(b)).catch(() => {});
    tick();
    const id = setInterval(tick, 12000);
    return () => {
      stop = true;
      clearInterval(id);
      clearTimeout(timer.current);
    };
  }, []);
  return (
    <div className="mm">
      <AudioSwitches className="mm-audio" />
      <div className="mm-left">
        <div className="mm-brand">
          <h1 className="mm-title">Cold<br />Read</h1>
          <div className="il-rule"><i /><b>Blockade</b><i /></div>
        </div>
        <ul className="mm-list" onMouseLeave={() => { clearTimeout(timer.current); timer.current = window.setTimeout(() => world.set({ pose: 'home' }), 900); }}>
          {ITEMS.map((it, i) => (
            <li key={it.k}>
              <button id={it.k === 'chain' ? 'mode-chain' : undefined} className={`mm-item ${hot === i ? 'hot' : ''} ${it.k === 'chain' ? 'lead' : ''}`} onMouseEnter={() => preview(i)} onFocus={() => preview(i)} onClick={() => choose(i)}>
                <span className="mm-idx">{String(i + 1).padStart(2, '0')}</span>
                <span className="mm-label">{it.label}</span>
                {it.sub && fresh && <span className="mm-new">Start here</span>}
                {it.sub && <span className="mm-caret">{open ? '−' : '+'}</span>}
              </button>
              {it.sub && open && (
                <ul className="mm-sub">
                  {it.sub.map((s) => (
                    <li key={s.k}>
                      <button className={`mm-subitem ${s.k === 'learn' && fresh ? 'fresh' : ''}`} disabled={(s.k === 'quick' || s.k === 'crew') && !fleetOk} onMouseEnter={() => play('hover')} onClick={() => { play('select'); onGo(s.k); }}>
                        <span>{s.label}</span>
                        <small>{s.note}</small>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
        <div className="mm-ticker">
          <span className="live-dot" />
          <span>Sepolia</span><i>·</i><span>Block {block === null ? '…' : block.toLocaleString()}</span><i>·</i><span>FHEVM encrypted</span>
        </div>
      </div>
      <aside className="mm-detail" key={item.k}>
        <Corners />
        <span className="cap">Selected · {String(hot + 1).padStart(2, '0')}</span>
        <b>{item.title}</b>
        <p>{item.desc}</p>
        {item.tags && <div className="mm-tags">{item.tags.map((t) => <span key={t} className="tag">{t}</span>)}</div>}
        {item.k === 'watch' && (
          <form className="mm-watch" onSubmit={(e) => { e.preventDefault(); if (/^0x[0-9a-fA-F]{40}$/.test(addr.trim())) onWatch(addr.trim()); }}>
            <input type="text" placeholder="Table address 0x…" value={addr} onChange={(e) => setAddr(e.target.value)} />
            <button className="btn gold small" type="submit">Tune in</button>
          </form>
        )}
        {item.k === 'watch' && <button className="mm-learn" onClick={() => { play('select'); onReplay(); }}>No table live? <b>Replay a finished Sepolia table</b> <small>every move links to its transaction</small></button>}
        {!item.sub && item.k !== 'watch' && <button className="btn gold small" onClick={() => choose(hot)}>{item.k === 'chain' ? 'Enter →' : 'Open →'}</button>}
        {fresh && (item.k === 'chain' || item.sub) && (
          <button className="mm-learn" onClick={() => { play('select'); onGo('learn'); }}>
            New to the strait? <b>Take the first crossing with Mara</b> <small>2 min · guided</small>
          </button>
        )}
      </aside>
      <div className="mm-foot">Zama FHEVM · Sepolia · Phala TDX · Automata DCAP · ERC-7984 · EIP-7702<br /><span className="disclaimer">This project is not audited, endorsed or operated by Zama. Use at your own risk.</span></div>
    </div>
  );
}

function Rules({ onBack }: { onBack: () => void }) {
  return (
    <div className="stack">
      <header className="page-head">
        <p className="eyebrow">Rules of the strait</p>
        <h1 className="display">How to <em>play</em></h1>
        <p className="lead">Bluff about hulls you cannot see. The patrol counts in the dark and says one word.</p>
      </header>
      <div className="rule-grid">
        <article className="rule"><span className="idx">01</span><b>The chart</b><p>Four rows (A–D) and four columns (1–4) make eight lanes. Every player has four hidden boats. You see only yours.</p></article>
        <article className="rule"><span className="idx">02</span><b>Bid</b><p>Claim that a lane holds at least N hulls, counting everyone’s boats. “3 in B” means at least three hulls in row B. Openings start at 2.</p></article>
        <article className="rule"><span className="idx">03</span><b>Raise or call</b><p>The next player raises (more hulls, or the same number in a later lane: A, B, C, D, 1, 2, 3, 4) or calls liar.</p></article>
        <article className="rule"><span className="idx">04</span><b>The sweep</b><p>On a call, the patrol counts every hull in the lane and says only PASS (the bid was true) or SEIZED (it was a lie). No boat is ever shown.</p></article>
        <article className="rule"><span className="idx">05</span><b>Losing</b><p>If the bid was true, the caller loses a boat. If it was a lie, the bidder does. Two lost sweeps and you are out. The loser opens the next round.</p></article>
        <article className="rule"><span className="idx">06</span><b>Moving</b><p>Any bid or call after the opening one can carry a secret move: one boat, one step. It happens before your bid or call is judged, so you can slip a boat out of a lane and then call it.</p></article>
        <article className="rule"><span className="idx">07</span><b>Running hot</b><p>A second move in the same action adds heat to that boat. At three heat the patrol spots it, and its position is published with the next verdict.</p></article>
        <article className="rule"><span className="idx">08</span><b>Classes</b><p>Freighters count as two hulls, Ghosts as none, Runners move two steps. Rivals know your fleet has a Ghost, but not which boat it is.</p></article>
        <article className="rule"><span className="idx">09</span><b>Coves and reefs</b><p>Hidden on the chart, unknown to everyone. Ending a move on a cove finds it (only you know). Ending on a reef grounds the boat: its next move is lost.</p></article>
        <article className="rule"><span className="idx">10</span><b>Ping</b><p>Once per table, ask how many boats a rival has in a lane. Only you get the answer; everyone sees that you asked.</p></article>
        <article className="rule"><span className="idx">11</span><b>Crew</b><p>Two partners against a boss. You may not call your partner. Twice per table, signal: show your partner where one of your boats is.</p></article>
        <article className="rule"><span className="idx">12</span><b>The end</b><p>When a table ends the fog lifts: every boat’s track is drawn, and the audit re-checks every verdict and every bot move.</p></article>
      </div>
      <div className="row"><button className="btn ghost" onClick={onBack}>← Back</button></div>
    </div>
  );
}
