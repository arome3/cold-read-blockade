// The shared state of the one 3D world behind every screen. Screens say where the camera should be and what the
// strait shows; the World component reads it every frame. Effects (shake, flash) are fire-and-forget events.
import type { Table } from '@blockade/engine';
import { useEffect, useSyncExternalStore } from 'react';

export type Pose = 'title' | 'home' | 'play' | 'practice' | 'table' | 'voyage' | 'ladder' | 'market' | 'logbook' | 'rules' | 'watch' | 'fleet';

export interface Spot {
  seat: number;
  boat: number;
  r: number;
  c: number;
}

export interface WorldState {
  pose: Pose;
  /** A table to draw on the chart; null hides the boats and dims the chart. */
  table: Table | null;
  me: number;
  highlightLane: number | null;
  sweepLane: number | null;
  stamp: 'PASS' | 'SEIZED' | null;
  spotted: Spot[];
  /** Your boat picked on the 3D chart, and the cells it may move to. */
  selected: number | null;
  targets: { r: number; c: number }[];
  /** Picking on the 3D chart. */
  onBoat?: (boat: number) => void;
  onCell?: (r: number, c: number) => void;
  /** It is your move: the camera leans in a little. */
  myTurn?: boolean;
  /** A hull paint to try on the showcase boat (market). */
  paint?: number | null;
}

const initial: WorldState = {
  pose: 'title',
  table: null,
  me: 0,
  highlightLane: null,
  sweepLane: null,
  stamp: null,
  spotted: [],
  selected: null,
  targets: [],
};

let state: WorldState = initial;
const subs = new Set<() => void>();

export const world = {
  get: () => state,
  set(p: Partial<WorldState>) {
    state = { ...state, ...p };
    subs.forEach((f) => f());
  },
  /** Clear everything a table put in the world. */
  clearTable() {
    world.set({ table: null, highlightLane: null, sweepLane: null, stamp: null, spotted: [], selected: null, targets: [], onBoat: undefined, onCell: undefined, myTurn: false });
  },
  subscribe(f: () => void) {
    subs.add(f);
    return () => subs.delete(f);
  },
};

export const useWorld = () => useSyncExternalStore(world.subscribe, world.get);

/** A screen's scene: set on mount and whenever its inputs change; the table is cleared when the screen leaves. */
export function useWorldScene(p: Partial<WorldState>, deps: unknown[]) {
  useEffect(() => {
    world.set(p);
  }, deps);
  useEffect(() => {
    const before = state.pose;
    return () => {
      world.clearTable();
      if (p.pose && state.pose === p.pose) world.set({ pose: before === p.pose ? 'home' : before });
    };
  }, []);
}

/** Set the camera pose while a screen is shown. */
export function usePose(pose: Pose) {
  useEffect(() => {
    world.set({ pose });
  }, [pose]);
}

// ---------------------------------------------------------------- effects

export type Fx = { kind: 'shake'; amount: number } | { kind: 'flash'; color: number; amount: number } | { kind: 'aberration'; amount: number } | { kind: 'sink'; r: number; c: number };
const fxSubs = new Set<(f: Fx) => void>();
export const fx = {
  emit: (f: Fx) => fxSubs.forEach((s) => s(f)),
  on(s: (f: Fx) => void) {
    fxSubs.add(s);
    return () => fxSubs.delete(s);
  },
  /** The verdict: a hit, the screen shakes, the lane washes in its colour. */
  verdict(pass: boolean) {
    fx.emit({ kind: 'shake', amount: 0.5 });
    fx.emit({ kind: 'flash', color: pass ? 0x8fe3b4 : 0xff5a5f, amount: 0.55 });
    fx.emit({ kind: 'aberration', amount: 1 });
  },
};

// ?demo in the URL exposes the world to scripted recordings (the demo video picks cells without a mouse)
if (typeof location !== 'undefined' && new URLSearchParams(location.search).has('demo')) (window as any).__world = world;
