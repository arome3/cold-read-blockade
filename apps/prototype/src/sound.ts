// Table sounds: recorded effects (made with ElevenLabs, in public/sfx) for the big moments, and small
// sounds made on the fly with Web Audio for the interface. Until a recording has loaded, its cue falls back
// to the synthesised version, so nothing is ever silent.
import { useEffect, useRef, useState } from 'react';

let ctx: AudioContext | null = null;
let muted = (() => {
  try {
    return localStorage.getItem('blockade.muted') === '1';
  } catch {
    return false;
  }
})();
export const isMuted = () => muted;
const pref = (k: string) => {
  try {
    return localStorage.getItem(k) !== '0';
  } catch {
    return true;
  }
};
const savePref = (k: string, on: boolean) => {
  try {
    localStorage.setItem(k, on ? '1' : '0');
  } catch {}
};
/** Separate switches for the menu music and the sea under every table; Sound on/off still silences everything. */
let musicOn = pref('blockade.music');
let seaOn = pref('blockade.sea');
export const isMusicOn = () => musicOn;
export const isSeaOn = () => seaOn;
export function setMusicOn(on: boolean) {
  musicOn = on;
  savePref('blockade.music', on);
  applyMusic();
}
export function setSeaOn(on: boolean) {
  seaOn = on;
  savePref('blockade.sea', on);
  ambienceMuted(muted);
}
export function setMuted(m: boolean) {
  muted = m;
  ambienceMuted(m);
  applyMusic();
  if (m) stopVoice();
  try {
    localStorage.setItem('blockade.muted', m ? '1' : '0');
  } catch {}
}

let bus: AudioNode | null = null;
let wet: AudioNode | null = null;
function ac() {
  if (!ctx) {
    ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    // master: a glue compressor; a send to a generated room so hits have a tail
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    const master = ctx.createGain();
    master.gain.value = 0.9;
    comp.connect(master).connect(ctx.destination);
    const len = Math.floor(ctx.sampleRate * 2.2);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    const verb = ctx.createConvolver();
    verb.buffer = ir;
    const send = ctx.createGain();
    send.gain.value = 0.28;
    send.connect(verb).connect(comp);
    bus = comp;
    wet = send;
    decodeSamples(ctx);
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}
/** Recorded cues. Fetched when the page loads, decoded once there is an audio context. */
const RECORDED = { bid: 0.9, call: 0.7, pass: 0.75, seized: 0.75, flare: 0.65, ping: 0.6, out: 0.75, impact: 0.8, heart: 0.85, whoosh: 0.55 } as const;
type Recorded = keyof typeof RECORDED;
const raw: Record<string, Promise<ArrayBuffer | null>> = {};
const buffers: Record<string, AudioBuffer> = {};
if (typeof window !== 'undefined' && typeof fetch !== 'undefined') {
  const base = (import.meta as any).env?.BASE_URL ?? '/';
  for (const n of [...Object.keys(RECORDED), 'sea'])
    raw[n] = fetch(`${base}sfx/${n}.mp3`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null);
}
let decoding = false;
function decodeSamples(a: AudioContext) {
  if (decoding) return;
  decoding = true;
  for (const [n, p] of Object.entries(raw))
    p.then((ab) => (ab ? a.decodeAudioData(ab) : null))
      .then((b) => {
        if (!b) return;
        buffers[n] = b;
        if (n === 'sea') seaReady();
      })
      .catch(() => {});
}
/** Play a recorded cue if it has loaded. Returns false so the caller can fall back to the synth. */
function recorded(n: Recorded) {
  const b = buffers[n];
  if (!b || !ctx) return false;
  const s = ctx.createBufferSource();
  s.buffer = b;
  const g = ctx.createGain();
  g.gain.value = RECORDED[n];
  s.connect(g);
  out(g, 0.15);
  s.start();
  return true;
}

/** Where a voice goes: the dry bus, plus some of it to the room. */
function out(g: AudioNode, room = 0.5) {
  g.connect(bus!);
  if (room > 0) {
    const r = ctx!.createGain();
    r.gain.value = room;
    g.connect(r).connect(wet!);
  }
}

function tone(freq: number, dur: number, type: OscillatorType = 'sine', gain = 0.12, at = 0, slide?: number, room = 0.4) {
  const a = ac();
  const t = a.currentTime + at;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g);
  out(g, room);
  o.start(t);
  o.stop(t + dur + 0.02);
}

function noise(dur: number, gain = 0.08, from = 3000, to = 300, room = 0.4) {
  const a = ac();
  const t = a.currentTime;
  const b = a.createBuffer(1, Math.floor(a.sampleRate * dur), a.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  const src = a.createBufferSource();
  src.buffer = b;
  const f = a.createBiquadFilter();
  f.type = 'bandpass';
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(gain, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g);
  out(g, room);
  src.start(t);
}

function horn(freq: number, dur: number, gain = 0.08, at = 0) {
  const a = ac();
  const t = a.currentTime + at;
  const f = a.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.setValueAtTime(300, t);
  f.frequency.linearRampToValueAtTime(1400, t + 0.12);
  f.frequency.exponentialRampToValueAtTime(260, t + dur);
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.06);
  g.gain.setValueAtTime(gain, t + dur * 0.6);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  for (const d of [-7, 0, 6]) {
    const o = a.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = freq;
    o.detune.value = d;
    o.connect(f);
    o.start(t);
    o.stop(t + dur + 0.05);
  }
  f.connect(g);
  out(g, 0.7);
}
/** A struck bell: a few inharmonic partials that ring out. */
function bell(freq: number, gain = 0.06, at = 0) {
  [1, 2.01, 2.76, 4.07].forEach((k, i) => tone(freq * k, 1.6 - i * 0.3, 'sine', gain / (i + 1), at, undefined, 0.9));
}

export type Cue = 'bid' | 'call' | 'pass' | 'seized' | 'flare' | 'ping' | 'out' | 'move' | 'hover' | 'select' | 'whoosh' | 'impact' | 'back' | 'heart' | 'focus';
export function play(cue: Cue) {
  if (muted || typeof window === 'undefined') return;
  try {
    ac();
    if (cue in RECORDED && recorded(cue as Recorded)) return;
    switch (cue) {
      case 'bid': noise(0.09, 0.22, 900, 160, 0.3); tone(110, 0.18, 'sine', 0.22, 0, 70, 0.3); tone(880, 0.05, 'triangle', 0.03, 0.01); break;
      case 'move': noise(0.5, 0.05, 400, 1200, 0.5); tone(180, 0.2, 'sine', 0.05, 0, 140); break;
      case 'call': horn(98, 1.1, 0.07); horn(146.8, 1.1, 0.05, 0.05); tone(55, 0.9, 'sine', 0.22, 0, 40, 0.2); break;
      case 'pass': bell(523.25, 0.07); bell(783.99, 0.05, 0.08); break;
      case 'seized': horn(73.4, 1.4, 0.09); horn(69.3, 1.4, 0.06, 0.02); noise(0.4, 0.2, 2400, 200, 0.6); break;
      case 'flare': noise(1.2, 0.09, 600, 5000, 0.8); tone(1200, 0.6, 'sine', 0.025, 0.1, 2600); break;
      case 'ping': tone(1480, 1.4, 'sine', 0.06, 0, 1440, 1); tone(1480, 1.4, 'sine', 0.025, 0.45, 1440, 1); break;
      case 'out': horn(55, 1.8, 0.08); break;
      case 'hover': noise(0.025, 0.035, 5200, 4000, 0); tone(3200, 0.02, 'sine', 0.008, 0, undefined, 0); break;
      case 'select': noise(0.04, 0.08, 2600, 1800, 0.1); tone(660, 0.07, 'triangle', 0.045, 0, undefined, 0.2); tone(990, 0.1, 'sine', 0.035, 0.04, undefined, 0.3); break;
      case 'back': tone(740, 0.06, 'triangle', 0.035, 0, undefined, 0.2); tone(494, 0.09, 'sine', 0.035, 0.05, undefined, 0.3); break;
      case 'whoosh': noise(1.1, 0.07, 220, 2600, 0.5); break;
      // a nervous tell: two low heartbeats
      case 'heart': tone(58, 0.16, 'sine', 0.3, 0, 40, 0.2); tone(52, 0.2, 'sine', 0.24, 0.22, 36, 0.2); break;
      // the close-up comes into focus: a soft lens click and a breath of air
      case 'focus': noise(0.35, 0.03, 900, 300, 0.6); tone(2400, 0.03, 'sine', 0.012, 0, undefined, 0); break;
      case 'impact': tone(62, 0.9, 'sine', 0.42, 0, 34, 0.2); noise(0.5, 0.26, 1400, 90, 0.7); tone(124, 0.3, 'triangle', 0.1, 0, 60, 0.3); break;
    }
  } catch {}
}

/** A heartbeat under the count: slow at first, quicker the longer the patrol takes. Returns a stop. */
export function startHeartbeat() {
  let stopped = false, n = 0, id: ReturnType<typeof setTimeout> | undefined;
  const beat = () => {
    if (stopped) return;
    if (!muted) {
      try {
        ac();
        const lift = Math.min(n / 30, 1); // louder and a touch higher as it speeds up
        tone(56 + lift * 8, 0.16, 'sine', 0.26 + lift * 0.12, 0, 38, 0.2);
        tone(50 + lift * 8, 0.2, 'sine', 0.2 + lift * 0.1, 0.2, 34, 0.2);
        if (n % 2 === 1) noise(0.08, 0.05 + lift * 0.05, 300, 120, 0.3); // a low drum skin on every other beat
      } catch {}
    }
    n++;
    id = setTimeout(beat, Math.max(430, 1350 - n * 32)); // ~44 bpm up to ~140 over about half a minute
  };
  id = setTimeout(beat, 350);
  return () => { stopped = true; if (id) clearTimeout(id); };
}

const CUES: Record<string, Cue> = { bid: 'bid', call: 'call', spotted: 'flare', ping: 'ping', out: 'out', moved: 'move' };
/** Play a cue for each table event that arrives after the first render. */
export function useEventSounds(events: { type: string; pass?: boolean }[] | undefined) {
  const seen = useRef<number | null>(null);
  useEffect(() => {
    if (!events) return;
    if (seen.current === null) {
      seen.current = events.length;
      return;
    }
    const fresh = events.slice(seen.current);
    seen.current = events.length;
    fresh.slice(-3).forEach((e, i) =>
      setTimeout(() => play(e.type === 'verdict' ? (e.pass ? 'pass' : 'seized') : CUES[e.type] ?? 'bid'), i * 350),
    );
  }, [events?.length]);
}

/** The sea at night: filtered noise for surf and a slow wind, felt more than heard. Starts on the first gesture. */
let amb: { g: GainNode; stop: () => void; sea: boolean } | null = null;
/** The recorded sea, looped. Replaces the generated surf as soon as it has loaded. */
function playSea(a: AudioContext, g: GainNode) {
  const src = a.createBufferSource();
  src.buffer = buffers.sea;
  src.loop = true;
  const lvl = a.createGain();
  lvl.gain.setValueAtTime(0.0001, a.currentTime);
  lvl.gain.exponentialRampToValueAtTime(3, a.currentTime + 2.5);
  src.connect(lvl).connect(g);
  src.start();
  return () => {
    try { src.stop(); } catch {}
  };
}
function seaReady() {
  if (!amb || amb.sea || !ctx) return;
  const old = amb.stop;
  amb.stop = playSea(ctx, amb.g);
  amb.sea = true;
  setTimeout(old, 2500);
}
export function startAmbience() {
  if (amb || typeof window === 'undefined') return;
  try {
    const a = ac();
    const g0 = a.createGain();
    g0.gain.value = muted || !seaOn ? 0 : 0.14;
    g0.connect(a.destination); // ambience skips the compressor so hits never duck it
    if (buffers.sea) {
      amb = { g: g0, stop: playSea(a, g0), sea: true };
      return;
    }
    const len = a.sampleRate * 4;
    const b = a.createBuffer(2, len, a.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let last = 0;
      for (let i = 0; i < len; i++) {
        last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; // brown noise
        d[i] = last * 3.2;
      }
    }
    const src = a.createBufferSource();
    src.buffer = b;
    src.loop = true;
    const lp = a.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 420;
    const swell = a.createGain();
    swell.gain.value = 0.6;
    const lfo = a.createOscillator();
    lfo.frequency.value = 0.09;
    const lfoG = a.createGain();
    lfoG.gain.value = 0.35;
    lfo.connect(lfoG).connect(swell.gain);
    src.connect(lp).connect(swell).connect(g0);
    src.start();
    lfo.start();
    amb = {
      g: g0,
      sea: false,
      stop: () => {
        try { src.stop(); lfo.stop(); } catch {}
      },
    };
  } catch {}
}
export function ambienceMuted(m: boolean) {
  if (amb) amb.g.gain.value = m || !seaOn ? 0 : 0.14;
}

/** The menu theme (ElevenLabs Music, looped). Browsers only allow sound after a gesture, so it waits for the first
 *  click or key, then plays on the title and main menu and fades out when a table or any other screen opens. */
let unlocked = false;
let wantMusic = false;
let theme: Promise<AudioBuffer | null> | null = null;
let music: { g: GainNode; src: AudioBufferSourceNode | null; stopAt: number | null } | null = null;
const MUSIC_LEVEL = 0.32;
// fetched as soon as the page loads, so the first click only has to decode it
const themeRaw: Promise<ArrayBuffer | null> =
  typeof window !== 'undefined' && typeof fetch !== 'undefined'
    ? fetch(`${(import.meta as any).env?.BASE_URL ?? '/'}sfx/theme.mp3`).then((r) => (r.ok ? r.arrayBuffer() : null)).catch(() => null)
    : Promise.resolve(null);
function loadTheme(a: AudioContext) {
  if (!theme) theme = themeRaw.then((ab) => (ab ? a.decodeAudioData(ab) : null)).catch(() => null);
  return theme;
}
function applyMusic() {
  if (!unlocked || typeof window === 'undefined') return;
  try {
    const a = ac();
    if (!music) {
      const g = a.createGain();
      g.gain.value = 0;
      g.connect(a.destination);
      music = { g, src: null, stopAt: null };
    }
    const m = music;
    const now = a.currentTime;
    m.g.gain.cancelScheduledValues(now);
    m.g.gain.setValueAtTime(m.g.gain.value, now);
    if (wantMusic && !muted && musicOn) {
      if (m.stopAt !== null) {
        clearTimeout(m.stopAt);
        m.stopAt = null;
      }
      m.g.gain.linearRampToValueAtTime(MUSIC_LEVEL, now + 0.6);
      if (!m.src)
        loadTheme(a).then((b) => {
          if (!b || m.src || !wantMusic) return;
          const src = a.createBufferSource();
          src.buffer = b;
          src.loop = true;
          src.connect(m.g);
          src.start();
          m.src = src;
        });
    } else {
      m.g.gain.linearRampToValueAtTime(0, now + 1.4);
      if (m.src && m.stopAt === null)
        m.stopAt = window.setTimeout(() => {
          try { m.src?.stop(); } catch {}
          m.src = null;
          m.stopAt = null;
        }, 1600);
    }
  } catch {}
}
export function setMusic(on: boolean) {
  wantMusic = on;
  applyMusic();
}
/** Call on the first user gesture: starts the sea and, if wanted, the theme. */
export function unlockAudio() {
  if (unlocked) return;
  unlocked = true;
  startAmbience();
  applyMusic();
}

/** Mara's voice (ElevenLabs text to speech, in public/voice). Off until the player presses play in her panel;
 *  after that she reads each new step until the player stops her. One line at a time; a new line cuts the old one. */
let voice: HTMLAudioElement | null = null;
let voiceOn = (() => {
  try {
    return localStorage.getItem('blockade.voice') === '1';
  } catch {
    return false;
  }
})();
let speaking = false;
const voiceSubs = new Set<() => void>();
const notify = () => voiceSubs.forEach((f) => f());
export const isVoiceOn = () => voiceOn;
export function setVoiceOn(on: boolean) {
  voiceOn = on;
  try {
    localStorage.setItem('blockade.voice', on ? '1' : '0');
  } catch {}
  if (!on) stopVoice();
  notify();
}
export function stopVoice() {
  if (voice) {
    voice.pause();
    voice.onended = null;
    voice = null;
  }
  if (speaking) {
    speaking = false;
    notify();
  }
}
/** Speak a line. Only when the player has switched Mara on (or force, for the play button itself). */
export function speak(name: string, force = false): Promise<void> {
  stopVoice();
  if ((!voiceOn && !force) || muted || typeof window === 'undefined') return Promise.resolve();
  const base = (import.meta as any).env?.BASE_URL ?? '/';
  const a = new Audio(`${base}voice/${name}.mp3`);
  a.volume = 0.95;
  voice = a;
  speaking = true;
  notify();
  return new Promise((done) => {
    const end = () => {
      if (voice === a) {
        voice = null;
        speaking = false;
        notify();
      }
      done();
    };
    a.onended = end;
    a.play().catch(end);
  });
}
/** Whether Mara is talking right now, and whether she is switched on, for her play/stop button. */
export function useMara() {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    voiceSubs.add(f);
    return () => {
      voiceSubs.delete(f);
    };
  }, []);
  return { speaking, on: voiceOn };
}
