// A table on Sepolia: you against bots run in this browser. Everything secret is encrypted on chain; this
// screen only ever decrypts your own boats, your ping answers and what the table has opened.
import { CLASS_INFO, Dir, LANES, POLICIES, legalBids, tableFromChain } from '@blockade/engine';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Address, type Hex, formatEther } from 'viem';
import { type Marker } from '../Chart';
import { reachable } from '../Chart';
import { useWorldScene } from '../worldState';
import { ARENA, ARENA_ABI, type ChainWallet, type TxStage, txStages, SALVAGE, SALVAGE_ABI, SPONSORED, TABLE_ABI, injectedWallet, publicClient, sendTx, sponsoredWallet } from './fhe';
import { isMuted, play, setMuted, startHeartbeat, useEventSounds } from '../sound';
import { flyChip } from '../motion';
import { BoatArt, CardArt, CloseUp, Corners, Portrait } from '../art';
import { FairBadge } from './FairBadge';
import Select from '../Select';
import { laneLabel, laneShort } from '../lib';
import { type ChainTell, DEFAULT_SETTINGS, LocalBot, type Move, SeatClient, arenaNames, assertFair, attachTable, fairness, houseRoster, openRanked, openTable, playerKey, quickMatch } from './game';
import { CUSDT, CUSDT_DECIMALS, LOBBY, LOBBY_ABI, balanceOf, ensureOperator, eventOf, faucetCusdt, fmtUnits, opened } from './tokens';

type Snap = Awaited<ReturnType<SeatClient['snapshot']>>;
const FLEET = [0, 0, 1, 3]; // Skiff, Skiff, Freighter, Runner
const BOTS = ['clerk', 'fence'];
const DIRS = ['stay', 'up', 'down', 'left', 'right'];

function RelayerBanner({ failed, onReplay }: { failed: boolean; onReplay?: () => void }) {
  if (!failed) return null;
  return (
    <div className="relayer-down" role="status">
      <span className="cap">Zama relayer · not answering</span>
      <p>Zama's public testnet relayer turned down an encrypted move, so live moves may fail until it recovers (status.zama.org). It is not on this game's side. Meanwhile you can play practice, or watch a finished Sepolia table replayed from its on-chain log.</p>
      {onReplay && <button className="btn gold small" onClick={onReplay}>Replay a finished table →</button>}
    </div>
  );
}

export default function ChainTable({ onExit, onReplay }: { onExit: () => void; onReplay?: () => void }) {

  const [wallet, setWallet] = useState<ChainWallet | null>(null);
  const [balance, setBalance] = useState<string>('');
  const [cells, setCells] = useState<number[]>(() => randomCells());
  const [me, setMe] = useState<SeatClient | null>(null);
  const [bots, setBots] = useState<LocalBot[]>([]);
  const [tells, setTells] = useState<ChainTell[]>([]);
  // bots run in this browser draw a tell before each bid; the table watches it while the bid is sealed
  useEffect(() => {
    for (const b of bots)
      b.onTell = (tl) => {
        setTells((x) => [...x, tl]);
        add(`${b.label} ${tl.text}…`);
        play(tl.nervous ? 'heart' : 'focus');
      };
  }, [bots]);
  const [snap, setSnapRaw] = useState<Snap | null>(null);
  // public nodes behind a load balancer can answer from an older block: never step back to an older table
  const seen = useRef(-1);
  const stale = (x: Snap) => x.events.length < seen.current;
  const setSnap = (x: Snap | null) => {
    if (x && stale(x)) return;
    if (x) seen.current = x.events.length;
    setSnapRaw(x);
  };
  const [busy, setBusy] = useState<string>('');
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string>('');
  const [q, setQ] = useState(2);
  const [lane, setLane] = useState(0);
  const [queued, setQueued] = useState<Move[]>([]);
  const [pingTarget, setPingTarget] = useState(1);
  const [pingLane, setPingLane] = useState(0);
  const [mode, setMode] = useState<'bots' | 'house' | 'ranked' | 'stakes' | 'friends' | 'quick'>('bots');
  const stakeParam = new URLSearchParams(location.search).get('stake');
  const [stakeGame, setStakeGame] = useState<number | null>(null);
  const [stakeSeats, setStakeSeats] = useState(2);
  const [stakeAnte, setStakeAnte] = useState(5);
  const [cusdt, setCusdt] = useState<bigint | null>(null);
  const [rankedSeats, setRankedSeats] = useState(3);
  const [trust, setTrust] = useState<number[]>([]);
  const [muted, setM] = useState(isMuted());
  const [friendSeats, setFriendSeats] = useState(2);
  const [friendBots, setFriendBots] = useState(0);
  const joinTarget = new URLSearchParams(location.search).get('table') as Address | null;
  const inviteLink = me ? (stakeGame !== null ? `${location.origin}${location.pathname}?stake=${stakeGame}` : `${location.origin}${location.pathname}?table=${me.table}`) : '';
  const working = useRef(false); // the background loop is running
  const acting = useRef(false); // a player action is running: the loop waits for it
  const relayed = useRef<number | null>(null);
  const add = (m: string) => setLog((l) => [`${new Date().toLocaleTimeString()}  ${m}`, ...l].slice(0, 80));

  // a developer key in the URL fragment (#key=0x...) skips the wallet prompt; it is never stored
  useEffect(() => {
    const key = new URLSearchParams(location.hash.slice(1)).get('key');
    if (key) sponsoredWallet(key as Hex).then(setWallet);
  }, []);
  useEffect(() => {
    if (!wallet) return;
    try {
      localStorage.setItem('blockade.playerAddress', wallet.address);
    } catch {}
    publicClient.getBalance({ address: wallet.address }).then((b) => setBalance(formatEther(b)));
  }, [wallet, snap]);

  const actedKey = useRef('');
  const run = async (label: string, f: () => Promise<void>) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(label);
    setError('');
    try {
      while (working.current) await new Promise((r) => setTimeout(r, 200)); // let the loop finish its pass
      await f();
    } catch (e: any) {
      setError(friendly(e));
    } finally {
      acting.current = false;
      setBusy('');
    }
  };

  const joinExisting = (table: Address) =>
    run('Joining the table…', async () => {
      const mine = await attachTable(table, wallet!);
      if (mine.seat < 0) {
        setBusy('Encrypting your boats…');
        await mine.join(FLEET, [0, 0, 0, 0], cells, [0, 1, 2, 3]);
        add(`You took seat ${mine.seat + 1}`);
      } else {
        await mine.refreshOwn().catch(() => {});
        add(`Back at seat ${mine.seat + 1}`);
      }
      setMe(mine);
      setSnap(await mine.snapshot());
    });

  const quick = () =>
    run('Looking for players…', async () => {
      const table = await quickMatch(wallet!, 3, add);
      add(`Matched: table ${table}`);
      working.current = false;
      acting.current = false;
      await joinExisting(table);
    });

  useEventSounds(snap?.events as any);
  // the Arena's label for each seat: house bots attested in Intel TDX machines, or a bot's own claim
  const playersKey = snap?.players?.join(',') ?? '';
  const [arena, setArena] = useState<{ name: string; who?: string }[]>([]);
  useEffect(() => {
    if (!ARENA || !snap?.players?.length) return;
    publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'trustOfMany', args: [snap.players] }).then((t: any) => setTrust([...t].map(Number))).catch(() => {});
    arenaNames(snap.players).then(setArena).catch(() => {});
  }, [playersKey]);

  // House bots run on a paid Phala TDX machine; it is switched off, so the house is shown but closed.
  const HOUSE_OPEN = false;

  const startHouse = () =>
    run('Opening a table on Sepolia…', async () => {
      const house = await houseRoster(4);
      if (house.length < 2) throw new Error('The house is closed right now: fewer than two attested house bots are online. Play against the browser bots, or try later.');
      const { table } = await openTable(wallet!, [], add, undefined, 3, house);
      const mine = new SeatClient(table, wallet!, 'You');
      setBusy('Encrypting your boats…');
      await mine.join(FLEET, [0, 0, 0, 0], cells, [0, 1, 2, 3]);
      add('You took seat 1');
      await sendTx(wallet!, ARENA, ARENA_ABI, 'summon', [table, 2, 4]);
      add('Summoned two house bots. They run in Intel TDX machines on Phala Cloud; the Arena checked their attestations on chain.');
      setMe(mine);
      setSnap(await mine.snapshot());
    });

  const refreshCusdt = () => wallet && balanceOf(wallet, CUSDT).then(setCusdt).catch(() => {});
  useEffect(() => {
    if (wallet && (mode === 'stakes' || stakeParam)) refreshCusdt();
  }, [wallet, mode]);

  const faucet = () =>
    run('Minting 100 test cUSDT and wrapping it…', async () => {
      await faucetCusdt(wallet!);
      add('Added 100 test cUSDT to your confidential balance.');
      await refreshCusdt();
    });

  /** Stake the ante through the Lobby, have the KMS open whether it moved, then take the reserved seat. */
  const stakeAndJoin = (id: number) =>
    run('Staking your ante…', async () => {
      await ensureOperator(wallet!, CUSDT, LOBBY);
      const rc = await sendTx(wallet!, LOBBY, LOBBY_ABI, 'payAnte', [BigInt(id)]);
      const pending = eventOf(LOBBY_ABI, rc, 'AntePending');
      setBusy('The Zama KMS is checking the stake moved…');
      const pub = await opened(wallet!, [pending.okHandle]);
      const done = await sendTx(wallet!, LOBBY, LOBBY_ABI, 'confirmAnte', [BigInt(id), wallet!.address, pub.abiEncodedClearValues, pub.decryptionProof]);
      if (eventOf(LOBBY_ABI, done, 'AnteRefunded')) throw new Error('Every seat at that table is already paid for; your stake was returned.');
      const ok = eventOf(LOBBY_ABI, done, 'AnteConfirmed');
      if (!ok?.ok) throw new Error('The ante did not move: your cUSDT balance is too low.');
      add('Your stake is in escrow and your seat is reserved.');
      const g: any = await publicClient.readContract({ address: LOBBY, abi: LOBBY_ABI, functionName: 'game', args: [BigInt(id)] });
      const table = g[0] as Address;
      const mine = await attachTable(table, wallet!);
      if (mine.seat < 0) {
        setBusy('Encrypting your boats…');
        await mine.join(FLEET, [0, 0, 0, 0], cells, [0, 1, 2, 3]);
        add(`You took seat ${mine.seat + 1}`);
      }
      setStakeGame(id);
      setMe(mine);
      setSnap(await mine.snapshot());
      await refreshCusdt();
    });

  const startStakes = () =>
    run('Opening a stake table…', async () => {
      const ante = BigInt(stakeAnte) * 10n ** BigInt(CUSDT_DECIMALS);
      const rc = await sendTx(wallet!, LOBBY, LOBBY_ABI, 'openInvite', [{ ...DEFAULT_SETTINGS, seats: stakeSeats }, [], ante]);
      const ev = eventOf(LOBBY_ABI, rc, 'GameOpened');
      add(`Stake table #${ev.id} opened (${stakeAnte} cUSDT a seat). Share the link once you are seated.`);
      acting.current = false;
      await stakeAndJoin(Number(ev.id));
    });

  const startRanked = () =>
    run('Opening a ranked table…', async () => {
      const table = await openRanked(wallet!, rankedSeats, add);
      const mine = new SeatClient(table, wallet!, 'You');
      setBusy('Encrypting your boats…');
      await mine.join(FLEET, [0, 0, 0, 0], cells, [0, 1, 2, 3]);
      add(HOUSE_OPEN ? 'You took seat 1. Share the link, or fill the empty seats with house bots.' : 'You took seat 1. Share the link with your friends.');
      setMe(mine);
      setSnap(await mine.snapshot());
    });

  const [summonedAt, setSummonedAt] = useState<number | null>(null);
  const fillWithHouse = () =>
    run('Summoning house bots…', async () => {
      const free = (snap?.totalSeats ?? 0) - (snap?.joined ?? 0);
      await sendTx(wallet!, ARENA, ARENA_ABI, 'summon', [me!.table, free, 4]);
      add(`Summoned ${free} house bot(s). They join from their TDX machines in about a minute.`);
      setSummonedAt(Date.now());
    });

  const start = () =>
    run('Opening a table on Sepolia…', async () => {
      const botList = mode === 'friends' ? ['fence', 'colonel', 'runner'].slice(0, friendBots) : BOTS;
      const total = mode === 'friends' ? friendSeats : BOTS.length + 1;
      const { table, bots: bs } = await openTable(wallet!, botList, add, undefined, total);
      const mine = new SeatClient(table, wallet!, 'You');
      setBusy('Encrypting your boats…');
      await mine.join(FLEET, [0, 0, 0, 0], cells, [0, 1, 2, 3]);
      add('You took seat 1');
      for (const b of bs) {
        setBusy(`${b.label} is placing boats…`);
        await b.joinRandom([0, 0, 2, 3]);
        add(`${b.label} took seat ${b.seat + 1}`);
      }
      if (total === bs.length + 1) {
        assertFair(await fairness(table));
        await sendTx(wallet!, table, TABLE_ABI, 'start', []);
        add('The table is set. Coves, reefs and orders are drawn in secret.');
      } else add('Waiting for your friends to join from the link.');
      setMe(mine);
      setBots(bs);
      setSnap(await mine.snapshot());
    });

  // the loop: refresh, let the bots act, relay what needs relaying
  useEffect(() => {
    if (!me) return;
    let stop = false;
    const tick = async () => {
      if (stop || working.current || acting.current) return;
      working.current = true;
      try {
        const s = await me.snapshot();
        if (stale(s)) return;
        setSnap(s);
        if (s.phase === 'open' && s.joined === s.totalSeats && me.seat === s.totalSeats - 1) {
          assertFair(await fairness(me.table)); // the creator could have preset it while the seats filled
          await sendTx(me.w, me.table, TABLE_ABI, 'start', []);
          add('Every seat is taken. Coves, reefs and orders are drawn in secret.');
          return;
        }
        for (const b of bots) {
          const line = await b.step(s);
          if (line) {
            add(line);
            setSnap(await me.snapshot());
            break;
          }
        }
        // relay each verdict once: a lagging node can still report "awaiting" after ours went through
        if (s.phase === 'awaiting' && s.caller === me.seat && relayed.current !== s.round) {
          setBusy('Relaying the patrol’s verdict…');
          try {
            const pass = await me.relayVerdict();
            relayed.current = s.round;
            add(`The patrol: ${pass ? 'PASS' : 'SEIZED'}`);
          } catch (e) {
            const now = await me.snapshot();
            if (now.phase === 'awaiting' && now.round === s.round) throw e; // a real failure: show it
            relayed.current = s.round; // someone else's relay landed first: nothing to report
          }
        }
        if (s.phase === 'finished' && !s.settled[me.seat]) {
          setBusy('Judging your secret order…');
          const r = await me.settle();
          add(`Your order: ${r.done ? 'done' : 'not done'}; cove finds ${r.finds}`);
        }
      } catch (e: any) {
        setError(friendly(e));
      } finally {
        working.current = false;
        if (!acting.current) setBusy(''); // a move of yours waiting on this pass keeps its label
      }
    };
    const id = setInterval(tick, 4000);
    tick();
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [me, bots]);

  const view = useMemo(() => (snap ? tableFromChain(snap) : null), [snap]);
  SEAT_NAMES = (snap?.seats ?? []).map((_, i) => bots.find((b) => b.seat === i)?.label ?? ((trust[i] && arena[i]?.name) || `Seat ${i + 1}`));
  // a node that trails the chain can still show the turn we just played: never act twice on the same state
  const stateKey = snap ? `${snap.round}-${snap.bid?.q ?? ''}-${snap.bid?.lane ?? ''}-${snap.toAct}` : '';
  const myTurn = !!snap && !!me && snap.phase === 'bidding' && snap.toAct === me.seat && snap.bid?.seat !== me.seat && stateKey !== actedKey.current; // your own bid standing means a node behind the chain
  // only raises the contract will take: a lower bid would revert after a minute of retries
  const legal = useMemo(() => (myTurn && view ? legalBids(view) : []), [myTurn, view]);
  const canBid = legal.some((b) => b.q === q && b.lane === lane);
  useEffect(() => {
    if (!legal.length) return;
    // a fresh round opens at the lowest bid, not wherever the dial was left
    if (!snap?.bid) {
      const low = legal.filter((b) => b.lane === lane).sort((a, b) => a.q - b.q)[0] ?? legal[0];
      setQ(low.q);
      setLane(low.lane);
      return;
    }
    if (canBid) return;
    const pick = legal.find((b) => b.lane === lane) ?? legal[0];
    setQ(pick.q);
    setLane(pick.lane);
  }, [myTurn ? `${snap?.round}-${snap?.bid?.q ?? ''}-${snap?.bid?.lane ?? ''}` : '']); // once per new turn, not every refresh
  const canMove = myTurn && !!snap?.bid && !!view?.settings.movement;
  const markers: Marker[] = useMemo(() => {
    if (!snap) return [];
    return snap.events
      .filter((e) => e.type === 'spotted')
      .map((e: any, i) => ({ key: `sp${i}`, seat: e.seat, pos: { r: e.row - 1, c: e.col - 1 }, label: `spotted ${e.seat + 1}.${e.boat + 1}` }));
  }, [snap]);

  // verdicts: a stamp for each new one, with the world's hit
  const [logOpen, setLogOpen] = useState(() => window.innerWidth > 900);
  const [chainStamp, setChainStamp] = useState<{ pass: boolean; loser: number; claim: string } | null>(null);
  const verdicts = useRef<number | null>(null);
  useEffect(() => {
    if (!snap) return;
    const vs = snap.events.filter((e: any) => e.type === 'verdict') as any[];
    if (verdicts.current === null) {
      verdicts.current = vs.length;
      return;
    }
    if (vs.length > verdicts.current) {
      const v = vs[vs.length - 1];
      verdicts.current = vs.length;
      setChainStamp({ pass: !!v.pass, loser: v.loser, claim: `${v.q} in ${laneLabel(v.lane)}` });
      play('impact');
      setTimeout(() => play(v.pass ? 'pass' : 'seized'), 140);
      const id = setTimeout(() => setChainStamp(null), 3200);
      return () => clearTimeout(id);
    }
  }, [snap?.events.length]);

  // the count: a heartbeat that quickens until the stamp lands
  const counting = !!snap && snap.phase === 'awaiting' && !chainStamp;
  useEffect(() => (counting ? startHeartbeat() : undefined), [counting]);

  // the world: your boats on the 3D chart, picked and moved right there
  const [sel3d, setSel3d] = useState<number | null>(null);
  const selB = sel3d !== null && view && me ? view.seats[me.seat]?.boats[sel3d] : null;
  const tgts = selB && canMove && queued.length < 2 ? reachable(selB.pos, CLASS_INFO[selB.cls].steps) : [];
  useWorldScene(
    {
      pose: view && snap && snap.phase !== 'open' ? 'table' : 'play',
      table: view && snap && snap.phase !== 'open' ? view : null,
      me: me?.seat ?? 0,
      highlightLane: snap?.bid?.lane ?? null,
      sweepLane: snap && (snap.phase === 'sides' || snap.phase === 'awaiting') ? snap.bid?.lane ?? null : null,
      stamp: chainStamp ? (chainStamp.pass ? 'PASS' : 'SEIZED') : null,
      spotted: markers.map((m) => ({ seat: m.seat, boat: 0, r: m.pos.r, c: m.pos.c })),
      selected: sel3d,
      myTurn: myTurn && !busy,
      targets: tgts.map((x) => x.cell),
      onBoat: (b) => setSel3d((s) => (s === b ? null : b)),
      onCell: (r, c) => {
        const tg = tgts.find((x) => x.cell.r === r && x.cell.c === c);
        if (tg && selB) {
          setQueued((qs) => [...qs, { boat: selB.id, d1: tg.dirs[0] ?? 0, d2: tg.dirs[1] ?? 0 }].slice(0, 2));
          setSel3d(null);
        }
      },
    },
    [view, snap?.phase, snap?.bid?.lane, markers, sel3d, canMove, queued.length, chainStamp, myTurn, busy],
  );
  // every bid flies from the bidder to the plate
  const chainBidKey = snap?.bid ? `${snap.round}:${snap.bid.q}:${snap.bid.lane}:${snap.bid.seat}` : '';
  const seenBid = useRef('');
  useEffect(() => {
    if (!snap?.bid || !me || !chainBidKey) return;
    if (seenBid.current === '') {
      seenBid.current = chainBidKey; // the bid standing when you sat down does not fly
      return;
    }
    if (seenBid.current === chainBidKey) return;
    seenBid.current = chainBidKey;
    const from = snap.bid.seat === me.seat ? document.querySelector('.hand') : document.querySelector(`.rival[data-seat="${snap.bid.seat}"]`);
    flyChip(from, document.querySelector('.bidplate'), `${snap.bid.q} · ${laneShort(snap.bid.lane)}`);
  }, [chainBidKey]);

  const act = (kind: 'bid' | 'call') =>
    run(kind === 'bid' ? 'Encrypting your move and bidding…' : 'Encrypting your move and calling…', async () => {
      actedKey.current = stateKey;
      try {
        if (kind === 'bid') await me!.bid(q, lane, queued);
        else await me!.call(queued);
      } catch (e) {
        actedKey.current = '';
        throw e;
      }
      add(kind === 'bid' ? `You bid ${q} in ${laneLabel(lane)}${queued.length ? `, with ${queued.length} move(s)` : ''}` : 'You call');
      setQueued([]);
      setSnap(await me!.snapshot());
    });

  if (!wallet) {
    return (
      <div className="hero gate-hero" id="chain-gate">
        <div className="copy">
        <header className="page-head">
          <p className="eyebrow">Sepolia · Zama FHEVM</p>
          <h1 className="display">Take a seat <em>in the dark.</em></h1>
          <p className="lead">A real table on Ethereum's Sepolia testnet. Your boats are encrypted in this browser; the contract counts them without ever seeing them.</p>
          <RelayerBanner failed={/relayer/i.test(error)} onReplay={onReplay} />
        </header>
        <div className="gate-card panel">
          <div className="gate-points">
            <div><b>01</b><span>{SPONSORED ? 'No wallet or ETH needed. This browser keeps a key for you.' : 'Bring a wallet with a little Sepolia ETH.'}</span></div>
            <div><b>02</b><span>{SPONSORED ? 'Gas is on the house, paid through a sponsored EIP-7702 account.' : 'The browser bots draw their gas from you: a few cents of test ETH.'}</span></div>
            <div><b>03</b><span>Only you can ever decrypt your own boats and your ping answers.</span></div>
          </div>
          <div className="row">
            {SPONSORED && <button className="btn gold xl" id="play-free" onClick={() => run('Setting up your key…', async () => setWallet(await sponsoredWallet(playerKey())))} disabled={!!busy}>{busy || 'Play now →'}</button>}
            <button className={SPONSORED ? 'btn ghost' : 'btn gold xl'} onClick={() => run('Connecting…', async () => setWallet(await injectedWallet()))} disabled={!!busy}>Connect a wallet</button>
            <button className="btn ghost" onClick={onExit}>Back</button>
          </div>
          {error && <p className="warn">{error}</p>}
        </div>
        </div>
      </div>
    );
  }

  const MODES = [
    { k: 'bots', idx: '01', t: 'Against bots', d: `${BOTS.map((b) => POLICIES[b].name).join(' and ')}, run from this tab.`, tag: 'Casual' },
    { k: 'house', idx: '02', t: 'Against the house', d: HOUSE_OPEN ? 'Bots sealed in Intel TDX machines, attested on chain.' : 'Bots sealed in Intel TDX machines. Offline for now.', tag: HOUSE_OPEN ? 'TDX' : 'Offline' },
    { k: 'ranked', idx: '03', t: 'Ranked', d: 'Standard rules. Counts toward the daily ladder.', tag: 'Ladder' },
    { k: 'stakes', idx: '04', t: 'For stakes', d: 'Ante confidential cUSDT. Winner takes the pot.', tag: 'cUSDT' },
    { k: 'friends', idx: '05', t: 'With friends', d: 'Open a table and share the link.', tag: 'Invite' },
    { k: 'quick', idx: '06', t: 'Quick match', d: 'Find an open 3-player table.', tag: 'Match' },
  ] as const;
  const phaseLabel = snap ? ({ open: 'Lobby', bidding: 'Bidding', awaiting: 'Counting', sides: 'Sides', finished: 'Ended' } as Record<string, string>)[snap.phase] ?? snap.phase : 'Setup';

  return (
    <div className="stack" id="chain-table">
      {!(view && snap && me && snap.phase !== 'open') && <div className="hud">
        <div className="hud-cell"><span>Wallet</span><b className="mono">{short(wallet.address)}</b></div>
        <div className="hud-cell"><span>Gas</span><b>{wallet.sponsored ? 'Sponsored' : balance ? `${Number(balance).toFixed(5)} ETH` : '…'}</b></div>
        {me && <div className="hud-cell"><span>Table</span><b><a className="mono" href={`https://sepolia.etherscan.io/address/${me.table}`} target="_blank" rel="noreferrer">{short(me.table)} ↗</a></b></div>}
        <div className="hud-cell"><span>Phase</span><b className="brass">{phaseLabel}{snap && snap.phase !== 'open' ? ` · R${snap.round}` : ''}</b></div>
        <div className="hud-cell grow status"><span>Status</span><b className={busy ? 'busy-text' : ''}>{busy || (snap ? statusLine(snap, me!) : 'Ready')}</b></div>
        <div className="hud-tools">
          {me && <a className="btn small ghost" href={`${location.origin}${location.pathname}?watch=${me.table}`} target="_blank" rel="noreferrer">Spectate ↗</a>}
          <button className="btn small ghost" onClick={() => { setMuted(!muted); setM(!muted); }}>{muted ? 'Sound off' : 'Sound on'}</button>
        </div>
      </div>}
      <span id="chain-debug" data-phase={snap?.phase} data-toact={snap?.toAct} data-seat={me?.seat} hidden />
      {error && !(view && snap && me && snap.phase !== 'open') && <div className="panel warn" id="chain-error">{error}</div>}
      {!(view && snap && me && snap.phase !== 'open') && wallet && <RelayerBanner failed={/relayer/i.test(error)} onReplay={onReplay} />}

      {!me && (
        <div className="setup">
          <header className="page-head">
            <p className="eyebrow">Choose your water</p>
            <h1 className="display">Open a table</h1>
          </header>
          <div className="setup-grid">
            <div className="stack">
              {stakeParam ? (
                <div className="panel stack accent">
                  <p className="eyebrow">Stake table #{stakeParam}</p>
                  <p className="lead">Your ante goes into the Lobby's escrow, encrypted. Winners are paid 95 blocks after the table ends.</p>
                  <div className="stat-row"><div className="stat"><span>Your cUSDT</span><b>{cusdt === null ? '…' : fmtUnits(cusdt, CUSDT_DECIMALS)}</b></div></div>
                  <div className="row">
                    <button className="btn ghost small" onClick={faucet} disabled={!!busy}>Get 100 test cUSDT</button>
                    <button className="btn gold" id="join-stake" onClick={() => stakeAndJoin(Number(stakeParam))} disabled={!!busy}>Stake and take a seat →</button>
                  </div>
                </div>
              ) : joinTarget ? (
                <div className="panel stack accent">
                  <p className="eyebrow">Invitation</p>
                  <p className="lead">You were invited to table <span className="mono">{short(joinTarget)}</span>.</p>
                  <div className="row"><button className="btn gold" id="join-table" onClick={() => joinExisting(joinTarget)} disabled={!!busy}>{busy ? <><span className="spin" /> Joining…</> : 'Join the table →'}</button></div>
                </div>
              ) : (
                <>
                  <div className="modes">
                    {MODES.map((m) => (
                      <button key={m.k} className={`mode ${mode === m.k ? 'on' : ''}`} onClick={() => setMode(m.k)} data-mode={m.k}>
                        <span className="idx">{m.idx} · {m.tag}</span>
                        <b>{m.t}</b>
                        <span>{m.d}</span>
                      </button>
                    ))}
                  </div>
                  <div className="panel stack accent brief">
                    {mode === 'bots' && (
                      <>
                        <p className="eyebrow">Briefing</p>
                        <p className="lead">Two bots, {BOTS.map((b) => POLICIES[b].name).join(' and ')}, play from this tab. Unranked; good for learning the chain's rhythm.</p>
                        <div className="row"><button className="btn gold" id="open-table" onClick={start} disabled={!!busy}>Open the table →</button></div>
                      </>
                    )}
                    {mode === 'house' && (
                      <>
                        <p className="eyebrow">Briefing · Intel TDX</p>
                        <p className="lead">House bots play from sealed Intel TDX machines. Nobody, us included, can read their keys or their boats. The Arena verified each machine's Intel quote on chain before seating it.</p>
                        {!HOUSE_OPEN && <p className="hint house-off">The house bots are offline for now. Play <button className="linkish" onClick={() => setMode('bots')}>Against bots</button> instead: same game, the bots play from your tab.</p>}
                        <div className="row"><button className="btn gold" id="open-house" onClick={startHouse} disabled={!HOUSE_OPEN || !!busy || !ARENA}>{!HOUSE_OPEN ? 'Offline for now' : busy ? <><span className="spin" /> Summoning…</> : 'Summon two house bots →'}</button></div>
                      </>
                    )}
                    {mode === 'ranked' && (
                      <>
                        <p className="eyebrow">Briefing · Ladder</p>
                        <p className="lead">Standard rules; counts toward the daily ladder. Every seat must be a player or an attested house bot.</p>
                        <div className="row">
                          <label>Seats <Select ariaLabel="Seats" value={rankedSeats} options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} onChange={setRankedSeats} /></label>
                          <button className="btn gold" id="open-ranked" onClick={startRanked} disabled={!!busy}>{busy ? <><span className="spin" /> Opening…</> : 'Open a ranked table →'}</button>
                        </div>
                      </>
                    )}
                    {mode === 'stakes' && (
                      <>
                        <p className="eyebrow">Briefing · Confidential USDT</p>
                        <p className="lead">Each player stakes the ante into the Lobby's escrow; nobody can see balances or stakes. The winner takes the pot 95 blocks after the end; if the rounds run out, stakes come back.</p>
                        <div className="stat-row"><div className="stat"><span>Your cUSDT</span><b id="cusdt-balance">{cusdt === null ? '…' : fmtUnits(cusdt, CUSDT_DECIMALS)}</b></div></div>
                        <div className="row">
                          <button className="btn small ghost" onClick={faucet} disabled={!!busy}>Get 100 test cUSDT</button>
                          <label>Seats <Select ariaLabel="Seats" value={stakeSeats} options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} onChange={setStakeSeats} /></label>
                          <label>Ante <Select ariaLabel="Ante" value={stakeAnte} options={[1, 5, 10, 25].map((n) => ({ value: n, label: `${n} cUSDT` }))} onChange={setStakeAnte} /></label>
                          <button className="btn gold" id="open-stakes" onClick={startStakes} disabled={!!busy}>{busy ? <><span className="spin" /> Opening…</> : 'Open a stake table →'}</button>
                        </div>
                      </>
                    )}
                    {mode === 'friends' && (
                      <>
                        <p className="eyebrow">Briefing · Private table</p>
                        <p className="lead">Open a table and send the link. Fill spare seats with bots if you like.</p>
                        <div className="row">
                          <label>Seats <Select ariaLabel="Seats" value={friendSeats} options={[2, 3, 4].map((n) => ({ value: n, label: String(n) }))} onChange={(n) => { setFriendSeats(n); setFriendBots(0); }} /></label>
                          <label>Bots <Select ariaLabel="Bots" value={friendBots} options={range(0, friendSeats - 2).map((n) => ({ value: n, label: String(n) }))} onChange={setFriendBots} /></label>
                          <button className="btn gold" onClick={start} disabled={!!busy}>{busy ? <><span className="spin" /> Opening…</> : 'Open and get a link →'}</button>
                        </div>
                      </>
                    )}
                    {mode === 'quick' && (
                      <>
                        <p className="eyebrow">Briefing · Matchmaking</p>
                        <p className="lead">Join the first open 3-player table, or open one for the next captain.</p>
                        <div className="row"><button className="btn gold" onClick={quick} disabled={!!busy}>Find a table →</button></div>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
            <aside className="panel stack fleet-card">
              <p className="eyebrow">Your fleet · sealed</p>
              <div className="fleet-slots">
                {cells.map((c, i) => (
                  <div key={i} className="slot">
                    <span className="cls">{['◆ Skiff', '◆ Skiff', '■ Freighter', '▲ Runner'][i]}</span>
                    <b className="mono">{LANES[c >> 2]}{(c & 3) + 1}</b>
                  </div>
                ))}
              </div>
              <p className="hint">Where your boats start. Encrypted before it leaves this tab; only you can read it.</p>
              <button className="btn ghost small" onClick={() => setCells(randomCells())} disabled={!!busy}>Shuffle positions</button>
            </aside>
          </div>
        </div>
      )}

      {me && snap?.phase === 'open' && (
        <div className="panel stack accent lobby">
          <p className="eyebrow"><span className="live-dot" /> Waiting for captains</p>
          <div className="seat-pips">{range(1, snap.totalSeats).map((n) => <i key={n} className={n <= snap.joined ? 'on' : ''} />)}<span>{snap.joined} of {snap.totalSeats} seats</span></div>
          <div className="invite"><code id="invite-link">{inviteLink}</code><button className="btn small" onClick={() => navigator.clipboard?.writeText(inviteLink)}>Copy link</button></div>
          {bots.length > 0 && <p className="hint">Keep this tab open: the bots at this table play from it.</p>}
          <p className="hint lobby-next">
            {snap.joined >= snap.totalSeats
              ? <><span className="spin" /> Every seat is filled. Starting the table on Sepolia…</>
              : summonedAt
                ? <><span className="spin" /> A house bot is on its way from its TDX machine. It takes about a minute to sit down; the game then starts by itself.</>
                : HOUSE_OPEN ? 'No start button needed: the game starts by itself once every seat is filled. Share the link, or fill the empty seats with house bots.' : 'No start button needed: the game starts by itself once every seat is filled. Share the link with your friends.'}
          </p>
          <div className="row"><button className="btn gold small" id="fill-house" onClick={fillWithHouse} disabled={!HOUSE_OPEN || !!busy || !ARENA} title={HOUSE_OPEN ? undefined : 'House bots are offline for now'}>{!HOUSE_OPEN ? 'House bots: offline for now' : busy ? <><span className="spin" /> Summoning…</> : 'Fill empty seats with house bots'}</button></div>
        </div>
      )}

      {view && snap && me && snap.phase !== 'open' && (
        <div className="board">
          <header className="b-top">
            <div className="b-title">
              <button className="b-leave" onClick={onExit}>◂ Leave</button>
              <div>
                <span className="eyebrow">Sepolia · {stakeGame !== null ? `stake table #${stakeGame}` : 'live table'}</span>
                <div className="mono-meta dim">
                  <a href={`https://sepolia.etherscan.io/address/${me.table}`} target="_blank" rel="noreferrer">{short(me.table)} ↗</a> · {wallet.sponsored ? 'gas sponsored' : `${Number(balance || 0).toFixed(4)} ETH`} · <a href={`${location.origin}${location.pathname}?watch=${me.table}`} target="_blank" rel="noreferrer">spectate ↗</a>
                </div>
                <FairBadge table={me.table} phase={snap.phase} />
              </div>
            </div>
            <div className={`bidplate ${snap.bid ? 'live' : ''}`} key={`${snap.bid?.q}-${snap.bid?.lane}`}>
              <Corners />
              <span className="cap">Standing bid</span>
              <b>{snap.bid ? <><span className="roll">{snap.bid.q}</span> in <em className="roll late">{laneLabel(snap.bid.lane)}</em></> : 'Open water'}</b>
              <div className="plate-foot">
                <span>Round <b>{snap.round}</b></span>
                <span className="by">{snap.bid ? (snap.bid.seat === me.seat ? 'Your bid' : nm(snap.bid.seat)) : 'No bid yet'}</span>
              </div>
            </div>
            <div className={`b-turn ${myTurn && !busy ? 'mine' : ''}`} id="chain-status">
              {busy ? <><span className="live-dot" />{busy}</> : statusLine(snap, me)}
            </div>
          </header>

          <aside className="b-left">
            {snap.seats.map((s, i) => i === me.seat ? null : (
              <div key={i} data-seat={i} className={`rival ${i === snap.toAct && snap.phase === 'bidding' ? 'acting thinking' : ''} ${s.out ? 'out' : ''}`}>
                <Corners />
                <Portrait who={(bots.find((b) => b.seat === i)?.policy ?? (trust[i] ? arena[i]?.who : undefined) ?? (trust[i] === 4 ? 'colonel' : trust[i] ? ['runner', 'fence', 'clerk'][i % 3] : ['captain', 'fence', 'runner', 'clerk'][i % 4]))} hue={SEAT_HUES[i % 4]} size={64} />
                <div className="rv-body">
                  <b>{nm(i)}</b>
                  {bots.some((b) => b.seat === i) ? <span className="tag">Browser bot</span> : trust[i] ? <span className={`trust t${trust[i]}`}>{TRUST[trust[i]]}</span> : <span className="tag">Player</span>}
                  <div className="pips">{s.alive.map((a, k) => <i key={k} className={a ? 'on' : ''} />)}</div>
                  <div className="rv-row">
                    <span className="strikes">{[0, 1].map((k) => <i key={k} className={k < s.strikes ? 'hit' : ''} />)}</span>
                    <span className="heat">{Array.from({ length: 4 }, (_, k) => <i key={k} className={k < s.secondMoves ? 'on' : ''} />)}</span>
                  </div>
                  <div className="hint">Salvage {snap.salvage[i]}</div>
                  {(() => {
                    const last = [...tells].reverse().find((x) => x.seat === i);
                    const live = i === snap.toAct && snap.phase === 'bidding';
                    const fresh = last && last.round === snap.round && !(snap.bid && snap.bid.seat === i && snap.bid.q === last.q && snap.bid.lane === last.lane);
                    const who = (bots.find((b) => b.seat === i)?.policy ?? (trust[i] ? arena[i]?.who : undefined) ?? (trust[i] === 4 ? 'colonel' : trust[i] ? ['runner', 'fence', 'clerk'][i % 3] : ['captain', 'fence', 'runner', 'clerk'][i % 4]));
                    if (live && fresh) return <><CloseUp who={who} name={nm(i)} tell={last!.text} shown nervous={last!.nervous} /><div className={`tell live ${last!.nervous ? 'nervous' : ''}`}><i>{nm(i)}</i> {last!.text}…</div></>;
                    if (live) return <><CloseUp who={who} name={nm(i)} shown={false} nervous={false} /><Deciding key={`${snap.round}-${snap.bid?.q}-${snap.bid?.lane}`} /></>;
                    return last && last.round >= snap.round - 1 ? <div className={`tell ${last.nervous ? 'nervous' : ''}`}>{last.text}</div> : null;
                  })()}
                </div>
              </div>
            ))}
          </aside>

          <aside className={`b-right ${logOpen ? 'open' : ''}`}>
            <button className="b-tab" onClick={() => setLogOpen((x) => !x)}>Signal log {logOpen ? '▸' : '◂'}</button>
            <div className="caselog">
              <Corners />
              <span className="cap">Signal log</span>
              {error && <p className="error" id="chain-error">{error}</p>}
              {error && /relayer/i.test(error) && onReplay && <button className="btn small ghost" onClick={onReplay}>Replay a finished table instead</button>}
              <ul className="log" id="chain-log">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
            </div>
          </aside>

          <footer className="b-bottom">
            <div className="hint-line">
              {snap.phase === 'finished' ? '' : canMove ? (sel3d !== null ? 'Pick a glowing cell.' : 'Tap one of your boats to move it with your bid or call.') : 'Your boats glow amber. Everything else is encrypted.'}
            </div>
            <div className="hand">
              <div className="me-status" title="Strikes: lose a sweep and you take one; at 2 you are out">
                <span className="cap">You</span>
                <span className="strikes">{[0, 1].map((k) => <i key={k} className={k < snap.seats[me.seat].strikes ? 'hit' : ''} />)}</span>
                <span className="me-boats">{snap.seats[me.seat].alive.filter(Boolean).length} boats</span>
              </div>
              {view.seats[me.seat].boats.map((b, i) => {
                const qd = queued.findIndex((m) => m.boat === b.id);
                return (
                  <button key={b.id} className={`fcard ${b.cls} ${!b.alive ? 'dead' : ''} ${sel3d === b.id ? 'sel' : ''}`} style={{ ['--i' as any]: i }} disabled={!b.alive} onMouseEnter={() => b.alive && play('hover')} onClick={() => { play('select'); setSel3d((x) => (x === b.id ? null : b.id)); }}>
                    <span className="fc-top"><span className="fc-n">{b.id + 1}</span><span className="fc-cls">{CLASS_INFO[b.cls].label}</span></span>
                    <CardArt cls={b.cls} />
                    <b className="fc-name">Boat {b.id + 1}</b>
                    <span className="fc-meta"><span className="mono">{b.alive ? `${LANES[b.pos.r]}${b.pos.c + 1}` : 'Sunk'}</span></span>
                    {qd >= 0 && <span className={`fc-move ${qd === 1 ? 'heat' : ''}`}>{DIRS[queued[qd].d1]}{queued[qd].d2 ? ` → ${DIRS[queued[qd].d2]}` : ''}{qd === 1 ? ' · +heat' : ''}</span>}
                  </button>
                );
              })}
            </div>
            {snap.phase !== 'finished' && !(snap.phase === 'sides' && snap.inSides[me.seat] && !snap.sealed[me.seat] && !busy) && (
              <div className={`dock ${myTurn && !busy ? '' : 'idle'}`} id={myTurn && !busy ? 'my-turn' : undefined} aria-hidden={!(myTurn && !busy)}>
                <div className="dial">
                  <Corners />
                  <span className="cap">Hulls</span>
                  <div className="stepper">
                    <button onClick={() => setQ(Math.max(1, q - 1))} aria-label="Fewer hulls">−</button>
                    <b>{q}</b>
                    <button onClick={() => setQ(Math.min(12, q + 1))} aria-label="More hulls">+</button>
                  </div>
                  <span className="cap">Row · column</span>
                  <div className="lanes">
                    {LANES.map((l, i) => <button key={l} className={lane === i ? 'on' : ''} onClick={() => { play('hover'); setLane(i); }}>{l}</button>)}
                  </div>
                </div>
                <div className="acts">
                  <button className="orb bid" id="do-bid" disabled={!myTurn || !!busy || !canBid} onClick={() => { play('bid'); act('bid'); }}><span>Bid</span><small>{q} in {laneShort(lane)}</small></button>
                  <button className="orb call" id="do-call" disabled={!myTurn || !!busy || !snap.bid} onClick={() => { play('call'); act('call'); }}><span>Call<br />liar</span></button>
                </div>
                <div className="aux">
                  {snap.seats[me.seat].pingsLeft > 0 && (
                    <>
                      <Select ariaLabel="Rival to ask" value={pingTarget} options={snap.seats.map((_, i) => i).filter((i) => i !== me.seat).map((i) => ({ value: i, label: nm(i) }))} onChange={setPingTarget} />
                      <Select ariaLabel="Lane" value={pingLane} options={LANES.map((l, i) => ({ value: i, label: i < 4 ? `Row ${l}` : `Column ${l}` }))} onChange={setPingLane} />
                      <button className="btn ghost small" disabled={!!busy} onClick={() => run('Pinging…', async () => { play('ping'); const n = await me.ping(pingTarget, pingLane); add(`Your ping: seat ${pingTarget + 1} has ${n} boat(s) in ${laneLabel(pingLane)}`); })}>Ping · {snap.seats[me.seat].pingsLeft}</button>
                    </>
                  )}
                  {queued.length > 0 && <button className="btn small ghost" onClick={() => setQueued([])}>Clear moves</button>}
                </div>
              </div>
            )}
            {snap.phase === 'sides' && snap.inSides[me.seat] && !snap.sealed[me.seat] && !busy && (
              <div className="dock sides" id="sides">
                <div className="dial">
                  <Corners />
                  <span className="cap">Seal a side, encrypted</span>
                  <div className="row">
                    {['Stay out', 'Back the bid', 'Back the call'].map((l, i) => (
                      <button key={l} className={`btn small ${i === 0 ? 'ghost' : 'gold'}`} disabled={!!busy} onClick={() => run('Sealing your side…', async () => { await me.sealSide(i); add(`You seal: ${l.toLowerCase()}`); })}>{l}</button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </footer>

          {busy && /Encrypting|Pinging|Sealing/.test(busy) && <SealTrack label={busy} bid={myTurn ? `${q} in ${laneShort(lane)}` : null} moves={queued.length} />}

          {snap.phase === 'finished' && (
            <div className="b-modal">
              <div className="results-wrap"><Results snap={snap} me={me} stakeGame={stakeGame} />{tells.length > 0 && <ChainRead snap={snap} tells={tells} />}</div>
            </div>
          )}

          {(snap.phase === 'awaiting' || chainStamp) && (
            <div className={`verdict ${chainStamp ? `stage3 ${chainStamp.pass ? 'pass' : 'seized'}` : 'stage1'}`} onClick={() => setChainStamp(null)}>
              <div className="v-claim">
                <span className="cap">The patrol sweeps</span>
                <b>“{chainStamp ? chainStamp.claim : snap.bid ? `${snap.bid.q} in ${laneLabel(snap.bid.lane)}` : ''}”</b>
              </div>
              {chainStamp ? (
                <div className="v-result">
                  <div className="v-stamp">{chainStamp.pass ? 'PASS' : 'SEIZED'}</div>
                  <p>{chainStamp.pass ? 'The bid was true.' : 'The bid was a lie.'} Seat {chainStamp.loser + 1}{chainStamp.loser === me.seat ? ' (you)' : ''} loses a boat. No boat was shown.</p>
                </div>
              ) : (
                <div className="v-count">
                  <ChainScramble />
                  <CountLines />
                  <div className="v-steps"><span className="done">Call sealed</span><span className="doing">Counting every hull under encryption</span><span>Proof verified on chain</span></div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {!(view && snap && me && snap.phase !== 'open') && log.length > 0 && (
        <div className="panel stack tight">
          <p className="eyebrow">Signal log</p>
          <ul className="log" id="chain-log">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
        </div>
      )}
      {!(view && snap && me && snap.phase !== 'open') && <div className="row"><button className="btn ghost" onClick={onExit}>← Leave</button></div>}
    </div>
  );
}

/** A rival deciding on chain: how long they have been at it, with their boats' tags ticking. */
function Deciding() {
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(t0);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, []);
  return (
    <div className="tell live">
      <span className="mulls">Reading the water<span className="dots"><b>.</b><b>.</b><b>.</b></span></span> <span className="dim mono">{Math.floor((now - t0) / 1000)}s</span>
    </div>
  );
}

/**
 * Your move on its way: sealed in this browser, checked by Zama's relayer, sent, mined. Every step is real and
 * timed, so the wait shows what the encryption is doing instead of a spinner.
 */
function SealTrack({ label, bid, moves }: { label: string; bid: string | null; moves: number }) {
  const [t0] = useState(() => Date.now());
  const [now, setNow] = useState(t0);
  const [at, setAt] = useState<Record<string, number>>({ seal: Date.now() });
  const [mined, setMined] = useState<TxStage | null>(null);
  const [hex, setHex] = useState('0x');
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<TxStage>).detail;
      setAt((x) => (x[d.stage] ? x : { ...x, [d.stage]: Date.now() }));
      if (d.stage === 'mined') setMined(d);
    };
    txStages.addEventListener('stage', on);
    const id = setInterval(() => {
      setNow(Date.now());
      setHex(`0x${Array.from({ length: 24 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')}`);
    }, 70);
    return () => {
      txStages.removeEventListener('stage', on);
      clearInterval(id);
    };
  }, []);
  const secs = (a?: number, b?: number) => (a ? `${(((b ?? now) - a) / 1000).toFixed(1)}s` : '');
  const steps = [
    { k: 'seal', end: 'sealed', label: 'Sealed in your browser, proof from Zama’s relayer' },
    { k: 'send', end: 'mined', label: 'Sent to Sepolia' },
  ];
  return (
    <div className="sealtrack" role="status">
      <Corners />
      <span className="cap">{label.replace('…', '')} · {secs(t0)}</span>
      <div className="st-cipher">{mined ? <>Mined in block <b>{mined.block?.toString() ?? '—'}</b></> : hex}</div>
      <ol>
        {steps.map((st) => (
          <li key={st.k} className={at[st.end] ? 'done' : at[st.k] ? 'doing' : ''}>
            <i />
            <span>{st.label}</span>
            <em>{at[st.k] ? secs(at[st.k], at[st.end]) : ''}</em>
          </li>
        ))}
      </ol>
      <p className="st-note">
        {bid ? <>The table will see: <b>a bid of {bid}</b>{moves ? <> and <b>{moves} sealed move{moves > 1 ? 's' : ''}</b></> : null}. </> : null}
        Where your boats are stays a ciphertext, to everyone, forever.
      </p>
    </div>
  );
}

/** Tells against the truth, for bids the patrol swept: the only bids whose truth the chain ever opens. */
function ChainRead({ snap, tells }: { snap: Snap; tells: ChainTell[] }) {
  const vs = snap.events.filter((e: any) => e.type === 'verdict') as any[];
  const judged = tells
    .map((t) => ({ t, v: vs.find((v) => v.round === t.round && v.lane === t.lane && v.q === t.q && v.bidder === t.seat) }))
    .filter((x) => x.v);
  if (!judged.length) return null;
  return (
    <div className="read">
      <span className="cap">The read · tells against the patrol's verdicts</span>
      {judged.map(({ t, v }, k) => (
        <div key={k} className="read-line">
          {nm(t.seat)} <i>{t.text}</i>, bid {t.q} in {laneLabel(t.lane)}: <b className={v.pass ? 'pass' : 'seized'}>{v.pass ? 'true' : 'a lie'}</b>
        </div>
      ))}
    </div>
  );
}

const TRUST = ['', 'Bot', 'Committed', 'Attested', 'House · TDX'];
const SEAT_HUES = ['#d4b26a', '#8fb8e3', '#c79be0', '#8fe3b4'];
const COUNT_LINES = [
  'The contract is adding up encrypted hulls…',
  'Every boat in the lane counts. Not one is shown.',
  'Zama’s key holders are opening one word…',
  'Nobody, not even us, sees the boats.',
  'Only PASS or SEIZED will ever come out.',
];
/** Says what the chain is doing while it counts, so the wait tells the story. */
function CountLines() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setI((x) => (x + 1) % COUNT_LINES.length), 3600);
    return () => clearInterval(id);
  }, []);
  return <p className="v-line" key={i} aria-live="polite">{COUNT_LINES[i]}</p>;
}
function ChainScramble() {
  const [txt, setTxt] = useState('0x0000000000000000');
  useEffect(() => {
    const id = setInterval(() => setTxt(`0x${Array.from({ length: 16 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')}`), 55);
    return () => clearInterval(id);
  }, []);
  return <div className="scramble">{txt}</div>;
}
function Seats({ snap, me, trust = [] }: { snap: Snap; me: number; trust?: number[] }) {
  return (
    <div className="seat-list">
      {snap.seats.map((s, i) => (
        <div key={i} className={`seat ${i === snap.toAct && snap.phase === 'bidding' ? 'acting' : ''} ${s.out ? 'out' : ''}`}>
          <div className="avatar" style={{ background: SEAT_HUES[i % 4] }}>{i === me ? 'Y' : i + 1}</div>
          <div>
            <div className="seat-name">
              {i === me ? 'You' : nm(i)}
              {trust[i] ? <span className={`trust t${trust[i]}`} title={trust[i] === 4 ? 'Its key was made inside an Intel TDX machine running our published release; verified on chain' : ''}>{TRUST[trust[i]]}</span> : null}
              {s.out && <span className="tag">out</span>}
            </div>
            <div className="seat-stats">
              <span>{s.alive.filter(Boolean).length} boats</span>
              <span className={s.strikes ? 'hot' : ''}>{s.strikes} strike{s.strikes === 1 ? '' : 's'}</span>
              <span className={s.secondMoves ? 'hot' : ''}>heat {s.secondMoves}</span>
            </div>
          </div>
          <div className="seat-salvage"><b>{snap.salvage[i]}</b><span>salvage</span></div>
        </div>
      ))}
    </div>
  );
}

function Results({ snap, me, stakeGame }: { snap: Snap; me: SeatClient; stakeGame: number | null }) {
  const [revealed, setRevealed] = useState('');
  const [claimed, setClaimed] = useState('');
  const [pot, setPot] = useState('');
  const won = snap.winnerTeam === snap.seats[me.seat].team;
  return (
    <div className={`panel stack results ${won ? 'won' : ''}`} id="results">
      <p className="eyebrow">Table ended</p>
      <h2 className="display">{won ? <>You hold <em>the strait.</em></> : snap.winnerTeam === 255 ? 'The rounds ran out' : `${nm(snap.seats.findIndex((s) => s.team === snap.winnerTeam))} wins`}</h2>
      <div className="stat-row">{snap.salvage.map((v, i) => <div key={i} className={`stat ${i === me.seat ? 'me' : ''}`}><span>{i === me.seat ? 'You' : nm(i)}</span><b>{v}</b></div>)}</div>
      {snap.settled[me.seat] && (
        <button
          className="btn gold"
          disabled={!!claimed}
          onClick={async () => {
            setClaimed('Claiming on Sepolia…');
            try {
              await sendTx(me.w, SALVAGE, SALVAGE_ABI, 'claimTable', [me.table]);
              setClaimed(`Claimed ${Math.max(0, snap.salvage[me.seat])} salvage into your confidential balance.`);
            } catch (e: any) {
              setClaimed(/AlreadyClaimed|claimed/i.test(String(e?.message)) ? 'Already claimed.' : `Could not claim: ${String(e?.shortMessage ?? e?.message).slice(0, 120)}`);
            }
          }}
        >
          {claimed === 'Claiming on Sepolia…' ? 'Claiming…' : 'Claim your salvage'}
        </button>
      )}
      {claimed && <p>{claimed}</p>}
      {stakeGame !== null && (
        <button
          className="btn"
          id="pay-out"
          disabled={pot === 'Paying out on Sepolia…'}
          onClick={async () => {
            setPot('Paying out on Sepolia…');
            try {
              const ended = BigInt((await publicClient.readContract({ address: me.table, abi: TABLE_ABI, functionName: 'endedAt' } as any)) as any);
              const now = await publicClient.getBlockNumber();
              if (now < ended + 95n) return setPot(`The pot is paid ${ended + 95n - now} block(s) from now (95 after the end, so a reorg cannot undo it).`);
              const rc = await sendTx(me.w, LOBBY, LOBBY_ABI, 'payOut', [BigInt(stakeGame)]);
              const ev = eventOf(LOBBY_ABI, rc, 'PaidOut');
              setPot(`Paid: ${ev.winners.length} winner(s), ${fmtUnits(ev.each, CUSDT_DECIMALS)} cUSDT each.`);
            } catch (e: any) {
              setPot(/AlreadyPaid/.test(String(e?.message)) ? 'The pot has been paid.' : String(e?.shortMessage ?? e?.message).slice(0, 200));
            }
          }}
        >
          {pot === 'Paying out on Sepolia…' ? 'Paying out…' : 'Pay out the pot'}
        </button>
      )}
      {pot && <p>{pot}</p>}
      <button
        className="btn ghost"
        disabled={!!revealed}
        onClick={async () => {
          setRevealed('Opening the secrets on Sepolia…');
          try {
            await sendTx(me.w, me.table as Address, TABLE_ABI, 'revealSecrets', []);
            const n = Number(await publicClient.readContract({ address: me.table, abi: TABLE_ABI, functionName: 'moveLogLength' } as any));
            if (n) await sendTx(me.w, me.table as Address, TABLE_ABI, 'revealMoves', [0n, BigInt(n)]);
            setRevealed(`Every boat, class, move, order, cove and reef of this table can now be decrypted by anyone (${n} move inputs). Watch the replay to see them drawn.`);
          } catch (e: any) {
            setRevealed('');
            setPot(`Could not lift the fog: ${String(e?.shortMessage ?? e?.message).slice(0, 120)}`);
          }
        }}
      >
        {revealed === 'Opening the secrets on Sepolia…' ? 'Opening…' : 'Lift the fog'}
      </button>
      {revealed && <p>{revealed}</p>}
    </div>
  );
}

/** Seat names for this table: browser bots by name, everyone else by seat. Set on each render of the table. */
let SEAT_NAMES: string[] = [];
const nm = (i: number) => SEAT_NAMES[i] ?? `Seat ${i + 1}`;

function statusLine(s: Snap, me: SeatClient) {
  if (s.phase === 'finished') return 'The table has ended';
  if (s.phase === 'sides') return s.swept ? 'Seats outside the call are sealing sides' : 'The patrol is sweeping the lane';
  if (s.phase === 'awaiting') return 'The patrol counts in the dark…';
  if (s.phase === 'open') {
    const left = s.totalSeats - s.joined;
    return left > 0 ? `Waiting for ${left} more ${left === 1 ? 'captain' : 'captains'}` : 'All seats filled. Starting the table…';
  }
  return s.toAct === me.seat ? 'Your turn' : `${nm(s.toAct)} is thinking`;
}

/** Plain words for the errors players actually hit. */
function friendly(e: any) {
  const m = String(e?.shortMessage ?? e?.message ?? e);
  if (/Relayer API error/i.test(m) && /insufficient funds/i.test(m)) return "Zama's testnet relayer is out of test ETH right now, so encrypted moves can't be submitted. This is on Zama's side; try again in a few minutes, or play a practice table meanwhile.";
  if (/Relayer API error|relayer/i.test(m)) return "Zama's testnet relayer didn't answer. Try again in a moment.";
  if (/User rejected|denied/i.test(m)) return 'You cancelled the transaction in your wallet.';
  return m.slice(0, 300);
}
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
function randomCells() {
  return [0, 1, 2, 3].map(() => Math.floor(Math.random() * 16));
}
