import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Action,
  CLASS_INFO,
  LearnedKey,
  learned,
  readPlayer,
  Dir,
  GameEvent,
  Move,
  Policy,
  RuleError,
  TALK,
  Table,
  act,
  aliveBoats,
  audit,
  botView,
  canCall,
  cellName,
  createTable,
  inLane,
  laneName,
  legalBids,
  pingAvailable,
  playBotTurn,
  probAtLeast,
  results,
} from '@blockade/engine';
import Chart, { Marker, previewPos, reachable } from './Chart';
import { BoatArt, CardArt, CloseUp, Corners, Portrait, Reaction, preloadTells } from './art';
import { play, setVoiceOn, speak, stopVoice, useMara } from './sound';
import Select from './Select';
import { flyChip } from './motion';
import { useWorldScene, world } from './worldState';
import { CLASS_GLYPH, PACES, Pace, SEAT_COLORS, caseFile, cipher, laneLabel, laneShort, lastHeat, movesOf, safeStore } from './lib';
import { FILE_NOTES, FILE_REVEAL_AT, type Dossier, Tell, fileTable, loadDossier, tellFor, tellScore } from './tells';

export interface TablePlanLite {
  seats: Parameters<typeof createTable>[0]['seats'];
  settings: Parameters<typeof createTable>[0]['settings'];
  seed: number;
  policies: Record<number, Policy>;
  title: string;
  coves?: { r: number; c: number }[];
  reefs?: { r: number; c: number }[];
  /** The guided first crossing: Mara walks the player through one round. */
  tutorial?: boolean;
}

interface Props {
  plan: TablePlanLite;
  pace: Pace;
  showOdds: boolean;
  me?: number;
  humanFalseRate?: number;
  habits?: Record<number, string>;
  onFinish: (t: Table) => void;
  onExit: () => void;
}

// ------------------------------------------------------------ the first crossing: Mara's script
type Focus = 'hand' | 'rivals' | 'dock' | 'call' | 'dart' | null;
interface CoachStep {
  title: string;
  text: string;
  focus: Focus;
  /** the table waits for "Next" (bots pause) */
  next?: string;
}
const TUTORIAL: CoachStep[] = [
  {
    title: 'First crossing',
    text: "I'm Mara. I'll sail you through one round, then the table is yours. The boats glowing amber are yours: Marlin, Heron, Wisp and Dart. Nobody else can see them. On chain they are encrypted, even from the table itself.",
    focus: 'hand',
    next: 'Next',
  },
  {
    title: 'The fog',
    text: 'The Runner and the Fence hide four boats each. You never see them. All you get are their cipher tags, which change whenever a boat moves.',
    focus: 'rivals',
    next: 'Next',
  },
  {
    title: 'Bid',
    text: 'A bid claims a lane holds at least that many hulls, counting everyone’s boats. Row B has your Marlin (1 hull) and Heron, a freighter (2 hulls). So “3 in Row B” is true whatever they hold. Open with it.',
    focus: 'dock',
  },
  {
    title: 'Read them',
    text: 'Now watch the rivals. While they decide, they give tells. What a tell means depends on who gives it: some fidget when they lie, one fidgets when he is honest. The end of each table shows you their patterns.',
    focus: 'rivals',
  },
  {
    title: 'Move in secret',
    text: 'The Fence claims 5 hulls in column 4. Yours there: Dart (1 hull) and Wisp, a ghost (0). And the Fence fidgeted, which for him usually means a lie. Before you call, slip Dart out of column 4: moves are secret and happen before the count, so his claim gets even further from the truth. Tap Dart, then a glowing cell.',
    focus: 'dart',
  },
  {
    title: 'Call',
    text: 'Column 4 just lost a hull and nobody saw it go. Now call him a liar.',
    focus: 'call',
  },
  {
    title: 'One word',
    text: 'SEIZED. The bid was a lie, so the Fence loses a boat. The patrol never showed a single boat. It counted encrypted hulls and said one word. Lose two sweeps and you are out. The table is yours now.',
    focus: null,
    next: 'Play on',
  },
];
const DART = 3;

/** Lessons that turn up the first time a mechanic does, once per browser. */
const TIPS: Record<string, string> = {
  tell: 'Rivals give tells while they decide, and each has their own pattern: for some, fidgeting means a lie; for one, it means the truth. The end of the table scores every tell against what really happened.',
  surrender: 'You lost a sweep, so the patrol takes one of your boats. Pick it from your hand. Keep the boats your bluffs need.',
  heat: 'A second move runs that boat hot. At three heat the patrol spots it and publishes where it was.',
  spotted: 'A flare: the patrol spotted a boat running hot. That is where it was, not where it is now.',
  ping: 'You have a ping. Ask the informant how many boats one rival has in a lane. Only you see the answer; everyone sees you asked.',
};

interface Overlay {
  stage: number; // 0 call sent, 1 decrypting, 2 proof verified, 3 stamp
  lane: number;
  bidText: string;
  pass: boolean;
  callerName: string;
  bidderName: string;
  loserName: string;
  loser: number;
  /** the other side of the call: the bidder when the caller lost, the caller when the bidder lost */
  winner: number;
}

const pick = <T,>(a: T[], n: number) => a[n % a.length];

/** The verdict in plain words: who called whom, whether the bid held, and who pays. */
function verdictLine(o: Overlay) {
  const caller = o.callerName === 'You' ? 'You' : o.callerName;
  const bidder = o.bidderName === 'You' ? 'your' : `${o.bidderName}'s`;
  const called = `${caller} called ${bidder} bid of ${o.bidText}.`;
  const held = o.pass ? 'There were enough hulls: the bid was true,' : 'There were not enough hulls: the bid was a lie,';
  const pays = o.loserName === 'You' ? 'so you lose a boat.' : `so ${o.loserName} loses a boat.`;
  return `${called} ${held} ${pays}`;
}

export default function TableView({ plan, pace, showOdds, me = 0, humanFalseRate, habits = {}, onFinish, onExit }: Props) {
  const [table, setTable] = useState<Table>(() => createTable({ seats: plan.seats, settings: plan.settings, seed: plan.seed, coves: plan.coves, reefs: plan.reefs }));
  const [tut, setTut] = useState<number | null>(plan.tutorial ? 0 : null);
  const step = tut !== null ? TUTORIAL[tut] : null;
  const [skippedMove, setSkippedMove] = useState(false);
  const coachBlocks = !!step?.next;
  const [thinking, setThinking] = useState<{ seat: number; tell: Tell | null; shown: boolean } | null>(null);
  const [tells, setTells] = useState<Tell[]>([]);
  const [lastTell, setLastTell] = useState<Record<number, Tell>>({});
  const [tip, setTip] = useState<string | null>(null);
  const scriptedAt = useRef(new Set<number>());
  const [selected, setSelected] = useState<number | null>(null);
  const [cellHint, setCellHint] = useState<string | null>(null);
  const [queued, setQueued] = useState<Move[]>([]);
  const [choice, setChoice] = useState<{ q: number; lane: number } | null>(null);
  const [surrender, setSurrender] = useState<number | null>(null);
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [talk, setTalk] = useState<Record<number, string>>({});
  const [ownAt, setOwnAt] = useState<Record<number, number>>({});
  const [flash, setFlash] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pingTarget, setPingTarget] = useState<number | null>(null);
  const [pingLane, setPingLane] = useState(0);
  const [shake, setShake] = useState(false);
  const timers = useRef<number[]>([]);
  const P = PACES[pace];
  const t = table;
  const mySeat = t.seats[me];
  const myTurn = t.phase === 'bidding' && t.toAct === me && !mySeat.out;
  const opening = !t.bid;
  const moveAllowed = myTurn && !opening && t.settings.movement;

  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useEffect(() => preloadTells(table.seats.filter((x) => x.kind === 'bot').map((x) => x.policy ?? '')), []);
  const later = (fn: () => void, ms: number) => {
    timers.current.push(window.setTimeout(fn, ms));
  };

  /** Fold a new table state in: talk, case-file snapshots, the verdict sequence, private flashes. */
  function absorb(prev: Table, next: Table, actor: number, a?: Action) {
    const fresh = next.events.slice(prev.events.length);
    const actorSeat = next.seats[actor];
    const persona = actorSeat.policy ?? 'captain';
    const lines = TALK[persona];
    if (actorSeat.kind === 'bot' && lines && a) {
      const kind = a.type === 'call' ? 'call' : a.type === 'bid' ? (prev.bid ? 'raise' : 'open') : null;
      if (kind) setTalk((x) => ({ ...x, [actor]: pick(lines[kind], next.events.length) }));
    }
    const v = fresh.find((e) => e.type === 'verdict') as Extract<GameEvent, { type: 'verdict' }> | undefined;
    if (v) {
      // What I had in the lane at the moment of the sweep (after the caller's moves).
      const own = prev.seats[me].boats.filter((b) => b.alive).reduce((n, b) => (inLane(next.seats[me].boats[b.id].pos, v.bid.lane) ? n + CLASS_INFO[b.cls].hull : n), 0);
      setOwnAt((o) => ({ ...o, [v.i]: own }));
      const name = (s: number) => (s === me ? 'You' : next.seats[s].name);
      setOverlay({ stage: 0, lane: v.bid.lane, bidText: `${v.bid.q} in ${laneLabel(v.bid.lane)}`, pass: v.pass, callerName: name(v.caller), bidderName: name(v.bid.seat), loserName: name(v.loser), loser: v.loser, winner: v.loser === v.caller ? v.bid.seat : v.caller });
      const d = P.verdict;
      later(() => setOverlay((o) => (o ? { ...o, stage: 1 } : o)), d * 0.15);
      later(() => setOverlay((o) => (o ? { ...o, stage: 2 } : o)), d * 0.75);
      later(() => {
        setOverlay((o) => (o ? { ...o, stage: 3 } : o));
        play('impact');
        play(v.pass ? 'pass' : 'seized');
        if (!v.pass || v.loser === me) setShake(true);
        later(() => setShake(false), 400);
        for (const s of next.seats) {
          if (s.kind !== 'bot' || !TALK[s.policy ?? '']) continue;
          if (s.id === v.loser) setTalk((x) => ({ ...x, [s.id]: pick(TALK[s.policy!].lose, v.i) }));
          else if (s.id === v.caller || s.id === v.bid.seat) setTalk((x) => ({ ...x, [s.id]: pick(TALK[s.policy!].win, v.i) }));
        }
      }, d);
      later(() => setOverlay(null), d + 2600); // long enough to see the loser wince
    }
    const mine = fresh.find((e) => (e.type === 'find' || e.type === 'aground') && e.seat === me);
    if (mine && (mine.type === 'find' || mine.type === 'aground')) {
      const b = next.seats[me].boats[mine.boat];
      setFlash(mine.type === 'find' ? `${b.name} found a cove at ${cellName(mine.pos)}. Only you know.` : `${b.name} ran aground at ${cellName(mine.pos)}. Its next move is lost.`);
      later(() => setFlash(null), 4200);
    }
    setTable(next);
  }

  /** In the first crossing the rivals follow Mara's script for one round: an honest raise, then a lie. */
  function scripted(tt: Table, seat: number): Action | null {
    if (tut === null || tut > 3) return null;
    const want = seat === 1 ? { q: 4, lane: 1 } : seat === 2 ? { q: 5, lane: 7 } : null;
    if (!want || !legalBids(tt).some((b) => b.q === want.q && b.lane === want.lane)) return null;
    return { type: 'bid', seat, ...want };
  }

  // Bots take their turns at the chosen pace. The decision is made at once; the wait shows the rival
  // thinking, and halfway through, their tell. The wait is where you read them.
  useEffect(() => {
    if (t.phase !== 'bidding' || overlay || pending || coachBlocks) return;
    const s = t.seats[t.toAct];
    if (s.kind !== 'bot') return;
    const before = t;
    let lastAction: Action | undefined;
    const script = scripted(before, s.id);
    if (script) scriptedAt.current.add(before.actions.length);
    const next = script
      ? act(before, (lastAction = script))
      : playBotTurn(before, s.id, (tt, a) => {
          lastAction = a;
          return act(tt, a);
        }, { policy: plan.policies[s.id], humanSeat: me, humanFalseRate });
    // in the lesson the lie gets a nervous tell and the honest raise a calm one, as Mara promises
    const tell = tellFor(before, next, s.id, lastAction, script ? s.id === 2 : undefined);
    // in the lesson's "Read them" step, give the player time to read Mara and then watch the face
    const dur = tut === 3 ? Math.max(4800, P.action) : pace === 'instant' ? (tell ? 3000 : 1300) : P.action;
    setThinking({ seat: s.id, tell, shown: false });
    const a = window.setTimeout(() => {
      if (!tell) return;
      setThinking((x) => (x ? { ...x, shown: true } : x));
      play(tell.nervous ? 'heart' : 'focus');
    }, tut === 3 ? 2200 : Math.min(dur * 0.4, 1400));
    const b = window.setTimeout(() => {
      setThinking(null);
      if (tell) {
        setTells((x) => [...x, tell]);
        setLastTell((x) => ({ ...x, [s.id]: tell }));
      }
      absorb(before, next, s.id, lastAction);
    }, dur);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
      setThinking(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, overlay, pending, coachBlocks]);

  // the first crossing moves on as the table does
  useEffect(() => {
    if (tut === 2 && t.bid?.seat === me) setTut(3);
    if (tut === 3 && myTurn) setTut(4);
    if (tut === 4 && queued.length > 0) setTut(5);
    if (tut === 5 && !overlay && t.events.some((e) => e.type === 'verdict')) setTut(6);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tut, t, queued.length, overlay]);
  // Mara can read each lesson step aloud: off until the player presses play, then on for each new step until stopped
  const VOICE = ['intro', 'fog', 'bid', 'read', 'move', 'call', 'word'];
  const tutRef = useRef(tut);
  tutRef.current = tut;
  const mara = useMara();
  const sayStep = (force = false) => {
    if (tut === null) return;
    if (tut === 5 && skippedMove) speak('skipped', force);
    else if (tut === 6 && t.events.some((e) => e.type === 'find' && e.seat === me)) speak('word', force).then(() => { if (tutRef.current === 6 && mara.on) speak('cove'); });
    else speak(VOICE[tut], force);
  };
  useEffect(() => {
    if (tut === null) {
      stopVoice();
      return;
    }
    sayStep();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tut, skippedMove]);
  useEffect(() => () => stopVoice(), []);
  const endTutorial = () => {
    setTut(null);
    safeStore('blockade.tutored', true);
    // Mara has just taught tells; no need to explain them again
    const seen = safeStore<string[]>('blockade.tips') ?? [];
    if (!seen.includes('tell')) safeStore('blockade.tips', [...seen, 'tell']);
  };

  function send(a: Action, label: string) {
    try {
      const next = act(t, a);
      const go = () => {
        setPending(null);
        absorb(t, next, me, a);
      };
      if (pace === 'instant') go();
      else {
        setPending(label);
        later(go, P.action);
      }
      if (a.type === 'bid' || a.type === 'call') {
        setQueued([]);
        setSelected(null);
        setChoice(null);
        setSurrender(null);
      }
    } catch (e) {
      setToast(e instanceof RuleError ? e.message : String(e));
      later(() => setToast(null), 2600);
    }
  }

  const bids = useMemo(() => (myTurn ? legalBids(t) : []), [t, myTurn]);
  const shownBids = bids.slice(0, 24);
  const oddsTable = useMemo(() => {
    if (!showOdds || !myTurn) return null;
    const vt = structuredClone(t);
    previewPos(t, me, queued).forEach((p, i) => (vt.seats[me].boats[i].pos = p));
    const view = botView(vt, me);
    const beliefs = new Map(view.rivals.map((r) => [r.seat, Array(8).fill(0.25)]));
    return (q: number, lane: number) => probAtLeast(view, q, lane, beliefs);
  }, [t, showOdds, myTurn, queued, me]);

  const mustSurrender = myTurn && mySeat.pendingSurrender;
  const callOk = myTurn && canCall(t, me);
  const callOdds = oddsTable && t.bid ? 1 - oddsTable(t.bid.q, t.bid.lane) : null;

  function onTarget(boat: number, dirs: Dir[]) {
    setQueued((q) => {
      const others = q.filter((m) => m.boat !== boat);
      const next = [...others, { boat, dirs }];
      return next.slice(-2);
    });
  }

  const heatsBySeat = t.seats.map((s) => lastHeat(t, s.id));
  const markers: Marker[] = [];
  for (const e of t.events) {
    if (e.type === 'spotted' && e.seat !== me && e.round >= t.round - 1) markers.push({ key: `sp${e.i}`, seat: e.seat, pos: e.pos, label: `spotted · r${e.round}` });
    if (e.type === 'signalDetail' && e.seat !== me && e.to?.includes(me)) markers.push({ key: `sg${e.i}`, seat: e.seat, pos: e.pos, label: `signal · r${e.round}` });
  }
  // what the reading bosses have learned about you (public events only, the same reads their policy uses)
  const readers = t.seats.filter((s) => s.kind === 'bot' && plan.policies[s.id]?.reads && !s.out);
  const myReads = useMemo(() => (readers.length && t.seats[me].kind === 'human' ? learned(readPlayer(t.events, me)) : []), [t.events.length, readers.length]);
  const readText = (k: LearnedKey, lane?: number) =>
    ({
      liar: 'Your bids keep getting swept SEIZED. They call you sooner now.',
      honest: 'Your swept bids were true. They believe you now, which makes this a good time to bluff.',
      timid: 'You rarely call. They bluff bigger when you are next to act.',
      trigger: 'You call a lot. They bid safer when you are next to act.',
      lane: `You keep bidding ${laneLabel(lane ?? 0)}. They think your hulls are there.`,
    })[k];
  const [readLog, setReadLog] = useState<{ key: string; round: number; text: string }[]>([]);
  useEffect(() => {
    const fresh = myReads.filter((r) => !readLog.some((x) => x.key === r.key + (r.lane ?? '')));
    if (!fresh.length || tut !== null) return;
    const add = fresh.map((r) => ({ key: r.key + (r.lane ?? ''), round: t.round, text: readText(r.key, r.lane) }));
    setReadLog((x) => [...x, ...add]);
    setTip(`They have your number. ${add[add.length - 1].text}`);
    play('focus');
    const id = window.setTimeout(() => setTip(null), 9000);
    timers.current.push(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myReads]);
  const entries = [
    ...readLog.map((r) => ({ key: `read-${r.key}`, round: r.round, kind: 'read' as const, text: `They read you: ${r.text}`, stale: false })),
    ...caseFile(t, me, ownAt, tells),
  ].sort((a, b) => b.round - a.round);
  const finished = t.phase === 'finished' && !overlay;
  const myResult = finished ? results(t)[me] : null;
  const auditResult = useMemo(() => (finished ? audit(t, plan.policies, [...scriptedAt.current]) : null), [finished, t, plan.policies]);
  const toActName = t.toAct === me ? 'You' : t.seats[t.toAct].name;

  // ------------------------------------------------------------ the world: your boats, picking, the lane
  const preview = previewPos(t, me, queued);
  const selBoat = selected !== null ? mySeat.boats[selected] : null;
  const targets0 = selBoat && moveAllowed && selBoat.alive && !selBoat.grounded ? reachable(preview[selBoat.id], CLASS_INFO[selBoat.cls].steps) : [];
  // the lesson is "slip Dart out of column 4": only offer cells that do
  const targets = step?.focus === 'dart' && selBoat?.id === DART ? targets0.filter((x) => x.cell.c !== 3) : targets0;
  const view = useMemo(() => {
    const v = structuredClone(t);
    preview.forEach((p, i) => (v.seats[me].boats[i].pos = p));
    return v;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, queued]);
  const spotted = useMemo(() => t.events.filter((e) => e.type === 'spotted' && e.round === t.round - 1).map((e: any) => ({ seat: e.seat, boat: e.boat, r: e.pos.r, c: e.pos.c })), [t]);
  // while Mara talks about the standing bid, the chart shows its lane, not the dial's
  // until you touch the dial the chart shows the standing bid's lane; then the lane you are building
  useEffect(() => setCellHint(null), [myTurn, t.round]);
  const [dialTouched, setDialTouched] = useState(false);
  useEffect(() => setDialTouched(false), [myTurn, t.bid?.q, t.bid?.lane]);
  const laneShown = choice && (dialTouched || !t.bid) && tut !== 4 && tut !== 5 ? choice.lane : t.bid?.lane ?? null;
  useWorldScene(
    {
      pose: 'table',
      table: view,
      me,
      highlightLane: overlay ? overlay.lane : laneShown,
      sweepLane: overlay && overlay.stage < 3 ? overlay.lane : null,
      stamp: overlay && overlay.stage >= 3 ? (overlay.pass ? 'PASS' : 'SEIZED') : null,
      spotted,
      selected,
      myTurn: myTurn && !pending,
      targets: targets.map((x) => x.cell),
      onBoat: (b) => {
        if (!mySeat.boats[b]?.alive) return;
        if (mustSurrender) return setSurrender(b);
        play('select');
        setSelected((s) => (s === b ? null : b));
      },
      onCell: (r, c) => {
        const tg = targets.find((x) => x.cell.r === r && x.cell.c === c);
        if (tg && selBoat) {
          onTarget(selBoat.id, tg.dirs);
          play('move');
          setSelected(null);
          setCellHint(null);
          return;
        }
        // tapping a cell first works too: pick the boat for you, or say why nothing can go there
        const cellName = `${'ABCD'[r]}${c + 1}`;
        const mine = mySeat.boats.filter((b) => b.alive && preview[b.id].r === r && preview[b.id].c === c);
        if (mine.length) {
          play('select');
          setSelected(mine[0].id);
          setCellHint(null);
          return;
        }
        if (!myTurn || mustSurrender) return;
        if (!moveAllowed) {
          setCellHint(opening ? 'The opening bid carries no move. You can move from your next bid.' : 'No moves left this turn.');
          return;
        }
        const lessonDart = step?.focus === 'dart';
        const can = mySeat.boats
          .filter((b) => b.alive && !b.grounded && (!lessonDart || b.id === DART))
          .map((b) => ({ b, tg: reachable(preview[b.id], CLASS_INFO[b.cls].steps).find((x) => x.cell.r === r && x.cell.c === c && (!lessonDart || x.cell.c !== 3)) }))
          .filter((x) => x.tg);
        if (can.length === 1) {
          onTarget(can[0].b.id, can[0].tg!.dirs);
          play('move');
          setSelected(null);
          setCellHint(`${can[0].b.name} moves to ${cellName} with your bid.`);
        } else if (can.length > 1) {
          play('select');
          setSelected(can[0].b.id);
          setCellHint(`${can.map((x) => x.b.name).join(' or ')} can reach ${cellName}. Tap ${cellName} again to send ${can[0].b.name}, or tap another boat.`);
        } else {
          setCellHint(`None of your boats can reach ${cellName} this turn. Most move 1 cell; Runners move 2.`);
        }
      },
    },
    [view, laneShown, overlay?.stage, spotted, selected, moveAllowed, mustSurrender, myTurn, pending],
  );

  // ------------------------------------------------------------ the bid you are building
  const minQ = bids.length ? Math.min(...bids.map((b) => b.q)) : 2;
  const [q, setQ] = useState(2);
  const lesson = tut === 2 ? { q: 3, lane: 1 } : null; // the first crossing opens with "3 in B"
  useEffect(() => {
    if (myTurn && bids.length) {
      const first = lesson ?? bids[0];
      setQ(first.q);
      setChoice({ q: first.q, lane: first.lane });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myTurn, t.bid?.q, t.bid?.lane, bids.length, bids[0]?.q, bids[0]?.lane, tut]);
  const legal = (qq: number, lane: number) => (lesson ? qq === lesson.q && lane === lesson.lane : bids.some((b) => b.q === qq && b.lane === lane));
  const setBid = (qq: number, lane: number) => {
    setDialTouched(true);
    setQ(qq);
    if (legal(qq, lane)) setChoice({ q: qq, lane });
    else {
      const l = [0, 1, 2, 3, 4, 5, 6, 7].find((x) => legal(qq, x));
      setChoice(l === undefined ? null : { q: qq, lane: l });
    }
    play('hover');
  };
  // your own hulls in each lane, after the moves you have queued: the half of the count you know
  const ownIn = [0, 1, 2, 3, 4, 5, 6, 7].map((l) => mySeat.boats.reduce((n, b) => (b.alive && inLane(preview[b.id], l) ? n + CLASS_INFO[b.cls].hull : n), 0));
  const canBid = !!choice && !(mustSurrender && surrender === null) && tut !== 4 && tut !== 5;
  const canCallNow = callOk && !(mustSurrender && surrender === null) && tut !== 4;
  const doBid = () => {
    if (!choice || !canBid) return;
    play('bid');
    send({ type: 'bid', seat: me, q: choice.q, lane: choice.lane, moves: queued.length ? queued : undefined, surrender: surrender ?? undefined }, 'Sending bid…');
  };
  const doCall = () => {
    if (!canCallNow) return;
    play('call');
    send({ type: 'call', seat: me, moves: queued.length ? queued : undefined, surrender: surrender ?? undefined }, 'Calling the patrol…');
  };
  const nudgeLane = (d: number) => {
    const from = choice?.lane ?? 0;
    for (let k = 1; k <= 8; k++) {
      const l = (from + d * k + 8) % 8;
      if (legal(q, l)) return setBid(q, l);
    }
  };
  // keys: 1-4 pick a boat, arrows set the bid, Enter bids, C calls, Backspace clears your moves
  useEffect(() => {
    if (!myTurn || pending || finished || overlay) return;
    const k = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[1-4]$/.test(e.key)) {
        const b = mySeat.boats[Number(e.key) - 1];
        if (!b?.alive) return;
        if (mustSurrender) setSurrender(b.id);
        else {
          play('select');
          setSelected((s) => (s === b.id ? null : b.id));
        }
      } else if (e.key === 'ArrowUp' && !lesson) setBid(Math.min(12, q + 1), choice?.lane ?? 0);
      else if (e.key === 'ArrowDown' && !lesson) setBid(Math.max(minQ, q - 1), choice?.lane ?? 0);
      else if (e.key === 'ArrowRight' && !lesson) nudgeLane(1);
      else if (e.key === 'ArrowLeft' && !lesson) nudgeLane(-1);
      else if (e.key === 'Enter') doBid();
      else if (e.key === 'c' || e.key === 'C') doCall();
      else if (e.key === 'Backspace') setQueued([]);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  });
  // every bid flies from the bidder to the plate
  const bidKey = t.bid ? `${t.round}:${t.bid.q}:${t.bid.lane}:${t.bid.seat}` : '';
  useEffect(() => {
    if (!t.bid) return;
    const from = t.bid.seat === me ? document.querySelector('.orb.bid') ?? document.querySelector('.hand') : document.querySelector(`.rival[data-seat="${t.bid.seat}"]`);
    flyChip(from, document.querySelector('.bidplate'), `${t.bid.q} · ${laneShort(t.bid.lane)}`, t.bid.seat === me ? undefined : () => play('bid'));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bidKey]);
  const [logOpen, setLogOpen] = useState(() => window.innerWidth > 900);
  const strikesMax = t.settings.strikes ?? 2;
  const pc = (s: number) => (t.seats[s].name === 'Mara' || t.seats[s].kind === 'human' ? 'captain' : t.seats[s].policy ?? 'captain');
  const HUES = ['#d4b26a', '#8fb8e3', '#e0937a', '#b49be0'];

  // just-in-time lessons: the first time a mechanic turns up, Mara explains it once
  const tipKey = tut !== null ? null
    : mustSurrender ? 'surrender'
    : queued.length === 2 ? 'heat'
    : spotted.length > 0 ? 'spotted'
    : thinking?.shown ? 'tell'
    : myTurn && t.round >= 2 && pingAvailable(t, me) ? 'ping'
    : null;
  useEffect(() => {
    if (!tipKey || tip) return;
    const seen = safeStore<string[]>('blockade.tips') ?? [];
    if (seen.includes(tipKey)) return;
    safeStore('blockade.tips', [...seen, tipKey]);
    setTip(TIPS[tipKey]);
    speak(`tip-${tipKey}`);
    const id = window.setTimeout(() => setTip(null), 11000);
    timers.current.push(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tipKey]);
  const fx = (f: Focus) => (step?.focus === f ? 'coach-focus' : '');
  const score = useMemo(() => tellScore(tells), [tells]);
  // the rival file: every table's tells against the truth, kept in this browser, so a read can be learned
  const [dossier, setDossier] = useState<Dossier>(() => loadDossier());
  const filed = useRef(false);
  useEffect(() => {
    if (!finished || filed.current || plan.tutorial || !score.size) return;
    filed.current = true;
    const by = new Map<string, { nervous: number; nervousLies: number; calm: number; calmLies: number }>();
    for (const [seat, sc] of score) {
      const p = pc(seat);
      const e = by.get(p) ?? { nervous: 0, nervousLies: 0, calm: 0, calmLies: 0 };
      by.set(p, { nervous: e.nervous + sc.nervous, nervousLies: e.nervousLies + sc.nervousLies, calm: e.calm + sc.calm, calmLies: e.calmLies + sc.calmLies });
    }
    setDossier(fileTable(by));
  }, [finished]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className={`board ${shake ? 'shake' : ''} ${step ? 'tutoring' : ''}`}>
      {/* ---------------------------------------------------------- top: title, the standing bid, whose turn */}
      <header className="b-top">
        <div className="b-title">
          <button className="b-leave" onClick={onExit}>◂ Leave</button>
          <div>
            <span className="eyebrow">{plan.title}</span>
            <div className="mono-meta dim">
              {t.settings.strikes === 1 ? 'One strike' : `${t.settings.strikes} strikes`} · opening {t.settings.openingMin}+
              {t.settings.maxRounds ? ` · ${t.settings.maxRounds} rounds` : ''}
              {t.settings.crew ? ' · crew' : ''}
            </div>
          </div>
        </div>
        <div className={`bidplate ${t.bid ? 'live' : ''}`} key={`${t.bid?.q}-${t.bid?.lane}`}>
          <Corners />
          <span className="cap">Standing bid</span>
          <b>{t.bid ? <><span className="roll">{t.bid.q}</span> in <em className="roll late">{laneLabel(t.bid.lane)}</em></> : 'Open water'}</b>
          <div className="plate-foot">
            <span>Round <b>{t.round}</b></span>
            <span className="by">{t.bid ? (t.bid.seat === me ? 'Your bid' : t.seats[t.bid.seat].name) : 'No bid yet'}</span>
          </div>
        </div>
        <div className={`b-turn ${myTurn ? 'mine' : ''}`}>
          {pending ? <><span className="live-dot" />{pending}</> : finished ? 'The fog lifts' : myTurn ? 'Your move' : <><span className="live-dot" />{toActName} to act</>}
        </div>
      </header>

      {/* ---------------------------------------------------------- left: the rivals */}
      <aside className={`b-left ${fx('rivals')}`}>
        {t.seats.filter((s) => s.id !== me).map((s) => {
          const heat = heatsBySeat[s.id].reduce((a, b) => a + b, 0);
          const partner = t.settings.crew && s.team === mySeat.team;
          return (
            <div key={s.id} data-seat={s.id} className={`rival ${t.toAct === s.id && t.phase === 'bidding' ? 'acting' : ''} ${thinking?.seat === s.id ? 'thinking' : ''} ${overlay?.stage === 3 ? (overlay.loser === s.id ? 'hit' : overlay.winner === s.id ? 'won' : '') : ''} ${s.out ? 'out' : ''} ${partner ? 'partner' : ''}`}>
              <Corners />
              <Portrait who={pc(s.id)} hue={HUES[s.id % 4]} size={64} />
              {overlay?.stage === 3 && s.kind === 'bot' && (overlay.loser === s.id || overlay.winner === s.id) && <Reaction who={pc(s.id)} name={s.name} won={overlay.winner === s.id} />}
              {thinking?.seat === s.id && <CloseUp who={pc(s.id)} name={s.name} tell={thinking.tell?.text} shown={thinking.shown} nervous={!!thinking.tell?.nervous} />}
              <div className="rv-body">
                <b>{s.name}</b>
                {partner && <span className="tag">Partner</span>}
                <div className="pips" title="Boats left">{s.boats.map((b) => <i key={b.id} className={b.alive ? 'on' : ''} />)}</div>
                <div className="rv-row">
                  <span className="strikes">{Array.from({ length: strikesMax }, (_, i) => <i key={i} className={i < s.strikes ? 'hit' : ''} />)}</span>
                  <span className="heat" title="Heat">{Array.from({ length: 4 }, (_, i) => <i key={i} className={i < heat ? 'on' : ''} />)}</span>
                </div>
                <div className="ciphers seals" title="Each boat is a sealed ciphertext on chain. A seal flashes when its boat moves; nobody can see where.">{s.boats.filter((b) => b.alive).map((b) => { const c = cipher(t.seed, s.id, b.id, movesOf(t, s.id, b.id)); return thinking?.seat === s.id ? <i key={b.id} className="seal busy" /> : <i key={`${b.id}-${c}`} className="seal" title={`Sealed: ${c}`} />; })}</div>
                {thinking?.seat === s.id ? (
                  <div className={`tell live ${thinking.shown && thinking.tell?.nervous ? 'nervous' : ''}`}>
                    {thinking.shown && thinking.tell ? <><i>{s.name.replace(/^The /, '')}</i> {thinking.tell.text}…</> : <span className="mulls">Reading the water<span className="dots"><b>.</b><b>.</b><b>.</b></span></span>}
                  </div>
                ) : (
                  <>
                    {talk[s.id] && <div className="talk">“{talk[s.id]}”</div>}
                    {lastTell[s.id] && lastTell[s.id].at >= t.events.length - 12 && <div className={`tell ${lastTell[s.id].nervous ? 'nervous' : ''}`}>{lastTell[s.id].text}</div>}
                  </>
                )}
                {habits[s.id] && <div className="hint">Habit: {habits[s.id]}</div>}
                {(() => {
                  const f = s.kind === 'bot' ? dossier[pc(s.id)] : undefined;
                  const n = f ? f.nervous + f.calm : 0;
                  if (!f || n < 3) return null;
                  return (
                    <div className="file" title={`Your file on ${s.name}: ${n} tells over ${f.tables} table${f.tables === 1 ? '' : 's'}.`}>
                      <span>File</span> nervous → lie <b>{f.nervousLies}/{f.nervous}</b> · calm → lie <b>{f.calmLies}/{f.calm}</b>
                      {n >= FILE_REVEAL_AT && FILE_NOTES[pc(s.id)] && <em>{FILE_NOTES[pc(s.id)]}</em>}
                    </div>
                  );
                })()}
                {myReads.length > 0 && plan.policies[s.id]?.reads && !s.out && <span className="has-number" title={myReads.map((r) => readText(r.key, r.lane)).join(' ')}>Has your number</span>}
              </div>
            </div>
          );
        })}
      </aside>

      {/* ---------------------------------------------------------- right: the case file */}
      <aside className={`b-right ${logOpen ? 'open' : ''}`}>
        <button className="b-tab" onClick={() => setLogOpen((x) => !x)}>Case file {logOpen ? '▸' : '◂'}</button>
        <div className="caselog">
          <Corners />
          <span className="cap">Case file</span>
          {entries.length === 0 ? (
            <p className="hint">Verdicts, pings and sightings collect here.</p>
          ) : (
            <div className="casefile">
              {entries.map((e) => (
                <div key={e.key} className={`entry ${e.kind} ${e.stale ? 'stale' : ''}`}>
                  <span className="r">R{e.round}</span>
                  {e.text}
                </div>
              ))}
            </div>
          )}
        </div>
      </aside>

      {/* ---------------------------------------------------------- bottom: your hand and the controls */}
      <footer className="b-bottom">
        <div className="hint-line">
          {finished ? '' : mustSurrender ? 'The patrol takes one boat. Pick which.' : cellHint && myTurn ? cellHint : opening && myTurn ? 'Open the bidding. The opening bid carries no move.' : moveAllowed ? (selBoat ? `Pick a glowing cell for ${selBoat.name}.` : 'Tap a boat, or the cell you want it to reach. One move is free; a second adds heat.') : 'Your boats glow amber. Everything else is fog.'}
        </div>
        <div className={`hand ${mustSurrender && surrender === null ? 'surrender' : ''} ${fx('hand')} ${overlay?.stage === 3 ? (overlay.loser === me ? 'hit' : overlay.winner === me ? 'won' : '') : ''}`}>
          <div className="me-status" title={`Strikes: lose a sweep and you take one; at ${strikesMax} you are out`}>
            <span className="cap">You</span>
            <span className="strikes">{Array.from({ length: strikesMax }, (_, i) => <i key={i} className={i < mySeat.strikes ? 'hit' : ''} />)}</span>
            <span className="me-boats">{mySeat.boats.filter((b) => b.alive).length} boats</span>
          </div>
          {mustSurrender && surrender === null && !overlay && (
            <div className="surrender-banner" role="alert">
              <b>You lost the last call.</b> Tap one of your boats to give it up to the patrol, then bid or call.
            </div>
          )}
          {mySeat.boats.map((b, i) => {
            const qd = queued.findIndex((m) => m.boat === b.id);
            return (
              <button
                key={b.id}
                className={`fcard ${b.cls} ${step?.focus === 'dart' && b.id === DART && selected !== DART ? 'coach-focus' : ''} ${!b.alive ? 'dead' : ''} ${selected === b.id ? 'sel' : ''} ${surrender === b.id ? 'surr' : ''} ${b.heat > 0 ? 'hot' : ''}`}
                style={{ ['--i' as any]: i }}
                disabled={!b.alive}
                onMouseEnter={() => b.alive && play('hover')}
                onClick={() => {
                  if (mustSurrender) return setSurrender(b.id);
                  play('select');
                  setSelected((s) => (s === b.id ? null : b.id));
                }}
              >
                <span className="fc-top"><span className="fc-n">{b.id + 1}</span><span className="fc-cls">{CLASS_INFO[b.cls].label}</span></span>
                <CardArt cls={b.cls} />
                <b className="fc-name">{b.name}</b>
                <span className="fc-meta">
                  <span className="mono">{b.alive ? cellName(preview[b.id]) : 'Sunk'}</span>
                  <span className="heat">{Array.from({ length: 3 }, (_, k) => <i key={k} className={k < b.heat ? 'on' : ''} />)}</span>
                </span>
                {qd >= 0 && <span className={`fc-move ${qd === 1 ? 'heat' : ''}`}>→ {cellName(preview[b.id])}{qd === 1 ? ' · +heat' : ''}</span>}
                {b.grounded && <span className="fc-move">Aground</span>}
              </button>
            );
          })}
        </div>

        {!finished && (
          <div className={`dock ${myTurn && !pending ? '' : 'idle'}`} aria-hidden={!(myTurn && !pending)}>
            <div className={`dial ${fx('dock')} ${tut === 4 || tut === 5 ? 'muted' : ''}`} onWheel={(e) => !lesson && setBid(e.deltaY < 0 ? Math.min(12, q + 1) : Math.max(minQ, q - 1), choice?.lane ?? 0)}>
              <Corners />
              <span className="cap">Hulls</span>
              <div className="stepper">
                <button onClick={() => setBid(Math.max(minQ, q - 1), choice?.lane ?? 0)} disabled={!!lesson || q <= minQ} aria-label="Fewer hulls">−</button>
                <b style={{ ['--rot' as any]: `${(q - 2) * 32}deg` }} title="Scroll or ↑ ↓">{q}</b>
                <button onClick={() => setBid(Math.min(12, q + 1), choice?.lane ?? 0)} disabled={!!lesson || q >= 12} aria-label="More hulls">+</button>
              </div>
              <span className="cap">Row · column</span>
              <div className="lanes">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((l) => (
                  <button key={l} className={`${choice?.lane === l ? 'on' : ''}`} disabled={!legal(q, l)} onMouseEnter={() => legal(q, l) && world.set({ highlightLane: l })} onMouseLeave={() => world.set({ highlightLane: laneShown })} onClick={() => setBid(q, l)}>
                    {laneName(l)}
                    {ownIn[l] > 0 && <i className="own" title={`You hold ${ownIn[l]} hull${ownIn[l] > 1 ? 's' : ''} here`}>{ownIn[l]}</i>}
                    {oddsTable && legal(q, l) && <small>{Math.round(oddsTable(q, l) * 100)}%</small>}
                  </button>
                ))}
              </div>
            </div>
            <div className="acts">
              <button
                className={`orb bid ${fx('dock')}`}
                disabled={!canBid}
                onClick={doBid}
                title="Enter"
              >
                <span>Bid</span>
                <small>{choice ? `${choice.q} in ${laneShort(choice.lane)}` : '—'}</small>
              </button>
              <button
                className={`orb call ${fx('call')}`}
                disabled={!canCallNow}
                title={!callOk && t.bid ? 'You may not call your partner' : 'C'}
                onClick={doCall}
              >
                <span>Call<br />liar</span>
                {callOdds !== null && <small>{Math.round(callOdds * 100)}%</small>}
              </button>
            </div>
            <div className="aux">
              {pingAvailable(t, me) && (
                <button className="btn small ghost" onClick={() => setPingTarget(t.seats.find((s) => s.id !== me && !s.out)?.id ?? null)}>
                  Ping · {mySeat.pingsLeft}{mySeat.mods.pingEveryRound ? '+1/rd' : ''}
                </button>
              )}
              {t.settings.crew && mySeat.signalsLeft > 0 && (
                <button className="btn small ghost" disabled={selected === null} onClick={() => selected !== null && send({ type: 'signal', seat: me, boat: selected }, 'Signalling…')}>
                  Signal {selected !== null ? mySeat.boats[selected].name : ''} · {mySeat.signalsLeft}
                </button>
              )}
              {queued.length > 0 && <button className="btn small ghost" onClick={() => setQueued([])}>Clear moves</button>}
            </div>
            {pingTarget !== null && (
              <div className="pingbox">
                <Corners />
                <span className="cap">Ask the informant</span>
                <div className="row">
                  <Select ariaLabel="Rival to ask" value={pingTarget} options={t.seats.filter((s) => s.id !== me && !s.out).map((s) => ({ value: s.id, label: s.name }))} onChange={setPingTarget} />
                  <span className="dim">has how many boats in</span>
                  <Select ariaLabel="Lane" value={pingLane} options={'ABCD1234'.split('').map((l, i) => ({ value: i, label: i < 4 ? `Row ${l}` : `Column ${l}` }))} onChange={setPingLane} />
                  <button className="btn small gold" onClick={() => { play('ping'); send({ type: 'ping', seat: me, target: pingTarget, lane: pingLane }, 'Asking the informant…'); setPingTarget(null); }}>Ping</button>
                  <button className="btn small ghost" onClick={() => setPingTarget(null)}>Cancel</button>
                </div>
              </div>
            )}
          </div>
        )}
      </footer>

      {/* ---------------------------------------------------------- the end */}
      {finished && myResult && auditResult && (
        <div className="b-modal">
          <div className={`panel stack results ${myResult.won ? 'won' : ''}`}>
            <Corners />
            {!t.settings.maxRounds && <EndBanner won={myResult.won} t={t} me={me} />}
            <p className="eyebrow">The fog lifts</p>
            <h2 className="display">{t.settings.maxRounds ? `${myResult.finds} cove${myResult.finds === 1 ? '' : 's'} found` : myResult.won ? <>You made it <em>through.</em></> : 'The patrol has you.'}</h2>
            <div className="results-grid">
              <Chart table={t} me={me} reveal markers={[]} />
              <div className="stack">
                <p className="hint">Every boat, move, cove and reef is public now. The audit rebuilds the table and checks every verdict and every bot move:</p>
                <div className="audit">{auditResult.lines.map((l, i) => <div key={i} className={`audit-line ${l.ok ? 'ok' : 'bad'}`}>{l.text}</div>)}</div>
                {readLog.length > 0 && (
                  <div className="read">
                    <span className="cap">What they learned about you</span>
                    {readLog.map((r) => <div key={r.key} className="read-line">{r.text}</div>)}
                  </div>
                )}
                {score.size > 0 && (
                  <div className="read">
                    <span className="cap">The read · tells against the truth</span>
                    {[...score.entries()].map(([seat, sc]) => (
                      <div key={seat} className="read-row">
                        <Portrait who={pc(seat)} hue={HUES[seat % 4]} size={32} />
                        <b>{t.seats[seat].name}</b>
                        <span>Nervous <em>{sc.nervous}</em>, {sc.nervousLies} {sc.nervousLies === 1 ? 'was a lie' : 'were lies'}</span>
                        <span>Calm <em>{sc.calm}</em>, {sc.calmLies} {sc.calmLies === 1 ? 'was a lie' : 'were lies'}</span>
                      </div>
                    ))}
                  </div>
                )}
                <div className="row"><button className="btn gold" onClick={() => onFinish(t)}>Continue →</button></div>
              </div>
            </div>
          </div>
        </div>
      )}

      {overlay && (
        <div className={`verdict stage${overlay.stage} ${overlay.pass ? 'pass' : 'seized'}`} onClick={() => overlay.stage === 3 && setOverlay(null)}>
          <div className="v-claim">
            <span className="cap">{overlay.callerName} called</span>
            <b>“{overlay.bidText}”</b>
          </div>
          {overlay.stage < 3 ? (
            <div className="v-count">
              <Scramble running={overlay.stage < 2} />
              <div className="v-steps">
                <span className={overlay.stage >= 0 ? 'done' : ''}>Call sealed</span>
                <span className={overlay.stage === 1 ? 'doing' : overlay.stage > 1 ? 'done' : ''}>Counting every hull under encryption</span>
                <span className={overlay.stage === 2 ? 'doing' : overlay.stage > 2 ? 'done' : ''}>Proof verified</span>
              </div>
            </div>
          ) : (
            <div className="v-result">
              <div className="v-stamp">{overlay.pass ? 'PASS' : 'SEIZED'}</div>
              <p className="v-plain">{verdictLine(overlay)}</p>
              <p className="v-note">The patrol counted every hull in secret. No boat was shown.</p>
            </div>
          )}
        </div>
      )}
      {step && !overlay && (
        <div className={`coach ${step.next ? 'blocking' : ''} ${step.focus === 'rivals' ? 'low' : ''}`} key={tut} role="dialog" aria-label={step.title}>
          <Corners />
          <Portrait who="captain" hue="#8fe3b4" size={64} />
          <div className="coach-body">
            <span className="cap">Mara · {step.title} <i>{(tut ?? 0) + 1}/{TUTORIAL.length}</i></span>
            <p>
              {tut === 5 && skippedMove ? 'No move then. His claim still needs 5 hulls in column 4, and your own boats there give him only 1. Call him a liar.' : step.text}
              {tut === 6 && t.events.some((e) => e.type === 'find' && e.seat === me) && ' And Dart found a cove on the way. Only you know it is there.'}
            </p>
            <div className="coach-acts">
              <button className="btn ghost small mara-voice" onClick={() => { if (mara.speaking) { setVoiceOn(false); } else { setVoiceOn(true); sayStep(true); } }} aria-label={mara.speaking ? 'Stop Mara' : 'Hear Mara'}>{mara.speaking ? '■ Stop' : '▶ Hear Mara'}</button>
              {step.next && <button className="btn gold small" onClick={() => (tut === TUTORIAL.length - 1 ? endTutorial() : setTut((x) => (x ?? 0) + 1))}>{step.next} →</button>}
              {tut === 4 && <button className="btn ghost small" onClick={() => { setSkippedMove(true); setTut(5); }}>Skip the move</button>}
              {tut !== TUTORIAL.length - 1 && <button className="coach-skip" onClick={endTutorial}>Skip the lesson</button>}
            </div>
          </div>
        </div>
      )}
      {tip && !overlay && !step && (
        <button className="coach tip" onClick={() => setTip(null)}>
          <Portrait who="captain" hue="#8fe3b4" size={40} />
          <span className="coach-body"><span className="cap">Mara</span><p>{tip}</p></span>
        </button>
      )}
      {flash && <div className="private-flash">{flash}</div>}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}

/** A rival's cipher tag while they decide: their boats may be moving under encryption. */
function Tick() {
  const [txt, setTxt] = useState('0x····…····');
  useEffect(() => {
    const h = () => Array.from({ length: 4 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
    const id = setInterval(() => setTxt(`0x${h()}…${h()}`), 90);
    return () => clearInterval(id);
  }, []);
  return <code className="ticking">{txt}</code>;
}

/** The patrol's count, shown as cipher text that scrambles while the network counts in the dark. */
function Scramble({ running }: { running: boolean }) {
  const [txt, setTxt] = useState('0x0000000000000000');
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setTxt(`0x${Array.from({ length: 16 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')}`), 55);
    return () => clearInterval(id);
  }, [running]);
  return <div className={`scramble ${running ? '' : 'locked'}`}>{txt}</div>;
}

/** The end of a table, said loudly: a brass VICTORY with light and sparks when you are the last captain afloat,
 *  a red stamp when the patrol takes you. Plays a short fanfare from the game's own sounds. */
function EndBanner({ won, t, me }: { won: boolean; t: Table; me: number }) {
  const res = results(t)[me];
  const winners = t.seats.filter((s) => results(t)[s.id].won).map((s) => (s.id === me ? 'You' : s.name));
  const rivalsOut = t.seats.filter((s) => s.id !== me && s.out).map((s) => s.name);
  useEffect(() => {
    const ids = won
      ? [window.setTimeout(() => play('impact'), 120), window.setTimeout(() => play('flare'), 420), window.setTimeout(() => play('pass'), 900)]
      : [window.setTimeout(() => play('seized'), 150)];
    return () => ids.forEach(clearTimeout);
  }, [won]);
  const sparks = useMemo(() => Array.from({ length: 26 }, (_, i) => {
    const a = (i / 26) * Math.PI * 2 + (i % 3) * 0.2;
    const d = 140 + ((i * 53) % 120);
    return { x: Math.cos(a) * d, y: Math.sin(a) * d * 0.55, delay: (i % 7) * 0.05, size: 3 + (i % 3) };
  }), []);
  return (
    <div className={`endbanner ${won ? 'win' : 'lose'}`} role="status">
      {won && <div className="eb-rays" aria-hidden="true" />}
      {won && (
        <div className="eb-sparks" aria-hidden="true">
          {sparks.map((p, i) => <i key={i} style={{ ['--x' as any]: `${p.x}px`, ['--y' as any]: `${p.y}px`, ['--d' as any]: `${p.delay}s`, width: p.size, height: p.size }} />)}
        </div>
      )}
      <div className="eb-stamp">{won ? 'Victory' : 'Seized'}</div>
      <div className="eb-sub">{won ? 'Last captain in the strait' : `${winners.join(' and ') || 'Nobody'} ${winners.length > 1 ? 'win' : 'wins'} the strait`}</div>
      <div className="eb-chips">
        {won && <span className="eb-chip gold">1st of {t.seats.length}</span>}
        <span className="eb-chip">{res.boatsLeft.length} {res.boatsLeft.length === 1 ? 'boat' : 'boats'} {won ? 'home' : 'left'}</span>
        {res.finds > 0 && <span className="eb-chip">{res.finds} {res.finds === 1 ? 'cove' : 'coves'} found</span>}
        {won && rivalsOut.length > 0 && <span className="eb-chip">Out: {rivalsOut.join(', ')}</span>}
        {!won && <span className="eb-chip">{res.lostSweeps} sweeps lost</span>}
      </div>
    </div>
  );
}
