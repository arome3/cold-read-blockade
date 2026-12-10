// The strait at night: a cinematic 3D view of the chart. A moonlit sea (shader waves, fresnel, a moon path),
// a hairline chart with brass corner ticks, your boats lit, rivals in the fog unless a flare spots them. A call
// sends the patrol cutter's searchlight down the lane while the count is made; the verdict pulses along it.
// `variant="hero"` draws the same sea with drifting boats and no table, for the home screen. View only: moves
// are chosen on the 2D chart. Pauses when off screen; respects reduced motion.
import type { Table } from '@blockade/engine';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

// ---------------------------------------------------------------- the 3D boat models (Tripo, from the Kling art)
const MODELS: Record<string, THREE.Object3D> = {};
let modelsReady: Promise<void> | null = null;
/** Load the four boat models once; boats built after this use them. */
export function loadBoatModels(): Promise<void> {
  if (!modelsReady) {
    const loader = new GLTFLoader();
    modelsReady = Promise.all(
      ['skiff', 'freighter', 'runner', 'ghost', 'cutter', 'smuggler', 'reef', 'crate'].map((cls) =>
        loader.loadAsync(`${import.meta.env.BASE_URL}models/${cls}.glb`).then((g) => {
          MODELS[cls] = g.scene;
        }).catch(() => {}),
      ),
    ).then(() => {});
  }
  return modelsReady;
}

export interface Strait3DProps {
  table?: Table | null;
  me?: number;
  highlightLane?: number | null;
  spotted?: { seat: number; boat: number; r: number; c: number }[];
  /** Set while a call is being counted: the searchlight sweeps this lane. */
  sweepLane?: number | null;
  /** The last verdict: colours the light and sends a pulse down the lane. */
  stamp?: 'PASS' | 'SEIZED' | null;
  /** Pixel height; omit with `fill` to take the parent's height. */
  height?: number;
  fill?: boolean;
  variant?: 'table' | 'hero';
}

export const CELL = 1.6;
export const ORIGIN = -1.5 * CELL;
export const at = (r: number, c: number) => new THREE.Vector3(ORIGIN + c * CELL, 0, ORIGIN + r * CELL);
export const C = {
  hull: 0xf2efe8,
  trim: 0xd4b26a,
  heat: 0xffa34d,
  spotted: 0xff6a4d,
  pass: 0x8fe3b4,
  seized: 0xff5a5f,
  lane: 0xd4b26a,
  line: 0xe9e4d8,
  sky: 0x05070b,
};
/** Hull paints won at the Market (Sepolia); the newest one is worn. */
const PAINTS: Record<string, number> = { 'Hull paint: Night Heron': 0x9aa7ff, 'Lantern: Harmattan amber': 0xffc46b, 'Pennant: Green Kite': 0x7dffa8, 'Wake: Moonlit silver': 0xe6eef7, 'Harbour pass (trial lot)': 0xd4b26a };
export function ownAccent() {
  try {
    const won: string[] = JSON.parse(localStorage.getItem('blockade.cosmetics') ?? '[]');
    for (const w of [...won].reverse()) if (PAINTS[w]) return PAINTS[w];
  } catch {}
  return C.trim;
}

export function label(text: string, color = 'rgba(233,228,216,0.72)', size = 44) {
  const cv = document.createElement('canvas');
  cv.width = 128;
  cv.height = 64;
  const g = cv.getContext('2d')!;
  g.font = `300 ${size}px "Space Grotesk", system-ui, sans-serif`;
  g.fillStyle = color;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 64, 34);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(0.9, 0.45, 1);
  return sp;
}

// ---------------------------------------------------------------- the sea

export const SEA_VERT = /* glsl */ `
uniform float uTime;
uniform float uSpecK;
uniform float uFoamK;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;
vec3 wave(vec2 p, vec2 dir, float amp, float len, float speed, inout vec3 tangent, inout vec3 binormal) {
  float k = 6.2831 / len;
  float f = k * (dot(dir, p) - speed * uTime);
  float a = amp;
  tangent += vec3(-dir.x * dir.x * a * k * sin(f), dir.x * a * k * cos(f), -dir.x * dir.y * a * k * sin(f));
  binormal += vec3(-dir.x * dir.y * a * k * sin(f), dir.y * a * k * cos(f), -dir.y * dir.y * a * k * sin(f));
  return vec3(dir.x * a * cos(f), a * sin(f), dir.y * a * cos(f));
}
void main() {
  vec3 p = position;
  vec3 t = vec3(1.0, 0.0, 0.0);
  vec3 b = vec3(0.0, 0.0, 1.0);
  vec3 d = vec3(0.0);
  d += wave(p.xz, normalize(vec2(1.0, 0.35)), 0.055, 7.5, 0.9, t, b);
  d += wave(p.xz, normalize(vec2(-0.4, 1.0)), 0.04, 4.6, 0.7, t, b);
  d += wave(p.xz, normalize(vec2(0.7, -0.6)), 0.022, 2.4, 0.55, t, b);
  d += wave(p.xz, normalize(vec2(-0.9, -0.2)), 0.012, 1.3, 0.45, t, b);
  p += d;
  vCrest = d.y;
  vNormal = normalize(cross(b, t));
  vec4 w = modelMatrix * vec4(p, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const SEA_FRAG = /* glsl */ `
uniform vec3 uDeep;
uniform vec3 uShallow;
uniform vec3 uSky;
uniform vec3 uMoonDir;
uniform vec3 uMoonColor;
uniform vec3 uFog;
uniform float uTime;
uniform float uSpecK;
uniform float uFoamK;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vCrest;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
}
void main() {
  vec3 V = normalize(cameraPosition - vWorld);
  // ripple detail on top of the waves
  vec2 q = vWorld.xz * 2.2;
  float n = noise(q + uTime * 0.25) * 0.5 + noise(q * 2.3 - uTime * 0.18) * 0.25;
  vec3 N = normalize(vNormal + vec3(n - 0.37, 0.0, noise(q.yx * 1.7 + uTime * 0.2) - 0.5) * 0.35);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
  vec3 col = mix(uDeep, uShallow, smoothstep(-0.05, 0.08, vCrest) * 0.6);
  col = mix(col, uSky, clamp(fres * 0.85, 0.0, 1.0));
  // the moon's path on the water
  vec3 H = normalize(uMoonDir + V);
  float spec = pow(max(dot(N, H), 0.0), 220.0) * 2.4 + pow(max(dot(N, H), 0.0), 24.0) * 0.08;
  col += uMoonColor * spec * uSpecK;
  // sparse foam on crests
  col += vec3(0.9) * smoothstep(0.075, 0.12, vCrest + n * 0.03) * 0.12 * uFoamK;
  float dist = length(vWorld.xz);
  float fog = smoothstep(9.0, 30.0, dist);
  gl_FragColor = vec4(mix(col, uFog, fog), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export const SKY_FRAG = /* glsl */ `
varying vec3 vDir;
uniform vec3 uTop;
uniform vec3 uHorizon;
uniform vec3 uMoonDir;
void main() {
  vec3 d = normalize(vDir);
  float h = clamp(d.y, -0.2, 1.0);
  vec3 col = mix(uHorizon, uTop, smoothstep(-0.02, 0.45, h));
  float m = max(dot(d, normalize(uMoonDir)), 0.0);
  col += vec3(0.95, 0.92, 0.85) * (smoothstep(0.9993, 0.9997, m) * 1.6 + pow(m, 90.0) * 0.18 + pow(m, 8.0) * 0.04);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// ---------------------------------------------------------------- boats

function hullShape(len: number, beam: number) {
  const s = new THREE.Shape();
  s.moveTo(-len / 2, -beam / 2);
  s.lineTo(len * 0.18, -beam / 2);
  s.quadraticCurveTo(len * 0.44, -beam * 0.45, len / 2, 0);
  s.quadraticCurveTo(len * 0.44, beam * 0.45, len * 0.18, beam / 2);
  s.lineTo(-len / 2, beam / 2);
  s.lineTo(-len / 2, -beam / 2);
  return s;
}

const SIZES: Record<string, [number, number, number]> = {
  skiff: [0.62, 0.22, 0.12],
  freighter: [0.92, 0.34, 0.16],
  ghost: [0.6, 0.2, 0.1],
  runner: [0.78, 0.18, 0.1],
  cutter: [0.95, 0.3, 0.16],
  smuggler: [0.66, 0.24, 0.12],
};

/** A prop model (reef, crate…) sized to `size` along its longest side, or null if it has not loaded. */
export function prop(name: string, size: number): THREE.Object3D | null {
  const m = MODELS[name];
  if (!m) return null;
  const c = m.clone(true);
  const box = new THREE.Box3().setFromObject(c);
  const v = box.getSize(new THREE.Vector3());
  c.scale.setScalar(size / Math.max(v.x, v.y, v.z, 1e-6));
  c.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = (mesh.material as THREE.MeshStandardMaterial).clone();
    if (mat.map) {
      mat.emissive = new THREE.Color(0xffffff);
      mat.emissiveMap = mat.map;
      mat.emissiveIntensity = 0.3;
    }
    mesh.material = mat;
  });
  return c;
}

export function boat(cls: string, opts: { hull?: number; accent?: number; glow?: number; ghostly?: boolean; lights?: boolean } = {}) {
  const [len, beam, depth] = SIZES[cls] ?? SIZES.skiff;
  const g = new THREE.Group();
  const model = MODELS[cls];
  if (model) {
    // the model is 1 unit long along z with its keel at y 0; lay it along x like the drawn hulls
    const m = model.clone(true);
    // lay the long axis along x (most models come long along z)
    const bb = new THREE.Box3().setFromObject(model);
    m.rotation.y = bb.max.x - bb.min.x > bb.max.z - bb.min.z ? 0 : Math.PI / 2;
    m.scale.setScalar(len * 1.55);
    m.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const src = mesh.material as THREE.MeshStandardMaterial;
      let mat: THREE.Material;
      if (opts.ghostly || cls === 'ghost') {
        // a ghost keeps its painted texture, washed pale blue and see-through, instead of a flat blue fill
        const c = src.clone();
        c.color = new THREE.Color(0xbfd9ff);
        c.transparent = true;
        c.opacity = opts.ghostly === false ? 0.85 : 0.55;
        c.depthWrite = false;
        c.emissive = new THREE.Color(0x6fb2ff);
        if (c.map) c.emissiveMap = c.map;
        c.emissiveIntensity = 0.55;
        c.roughness = 0.35;
        mat = c;
      } else {
        const c = src.clone();
        if (opts.hull !== undefined) c.color = new THREE.Color(opts.hull).multiplyScalar(1.4);
        if (opts.glow !== undefined) {
          c.emissive = new THREE.Color(opts.glow);
          c.emissiveIntensity = 0.35;
        }
        c.roughness = Math.min(1, (c.roughness ?? 0.7) * 0.85);
        // a little self-light from its own texture so it reads in the night scene
        if (opts.glow === undefined && c.map) {
          c.emissive = new THREE.Color(0xffffff);
          c.emissiveMap = c.map;
          c.emissiveIntensity = 0.32;
        }
        mat = c;
      }
      mesh.material = mat;
    });
    g.add(m);
    if (opts.lights !== false) {
      const lamp = (color: number, x: number, y: number, z: number) => {
        const l = new THREE.Mesh(new THREE.SphereGeometry(0.014, 8, 8), new THREE.MeshBasicMaterial({ color }));
        l.position.set(x, y, z);
        g.add(l);
      };
      lamp(0xff4d4d, len * 0.25, depth * 0.9, -beam * 0.45);
      lamp(0x4dff9a, len * 0.25, depth * 0.9, beam * 0.45);
    }
    return g;
  }
  const hullMat = new THREE.MeshPhysicalMaterial({
    color: opts.hull ?? C.hull,
    roughness: 0.32,
    metalness: 0.05,
    clearcoat: 0.8,
    clearcoatRoughness: 0.25,
    transparent: !!opts.ghostly,
    opacity: opts.ghostly ? 0.38 : 1,
    emissive: opts.glow ?? 0x000000,
    emissiveIntensity: opts.glow ? 0.8 : 0,
  });
  const geo = new THREE.ExtrudeGeometry(hullShape(len, beam), { depth, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2, curveSegments: 10 });
  geo.rotateX(-Math.PI / 2);
  const hull = new THREE.Mesh(geo, hullMat);
  hull.position.y = 0.02;
  g.add(hull);
  // the trim line: a thin brass band that blooms a little
  const trimMat = new THREE.MeshBasicMaterial({ color: opts.accent ?? C.trim, transparent: !!opts.ghostly, opacity: opts.ghostly ? 0.5 : 1 });
  const trim = new THREE.Mesh(new THREE.BoxGeometry(len * 0.82, 0.012, beam * 1.02), trimMat);
  trim.position.set(-len * 0.04, depth + 0.03, 0);
  g.add(trim);
  // the cabin
  const cabMat = new THREE.MeshPhysicalMaterial({ color: 0x1a1b1f, roughness: 0.2, metalness: 0.6, transparent: !!opts.ghostly, opacity: opts.ghostly ? 0.4 : 1 });
  const cab = new THREE.Mesh(new THREE.BoxGeometry(len * (cls === 'freighter' ? 0.22 : 0.3), 0.08, beam * 0.6), cabMat);
  cab.position.set(-len * (cls === 'freighter' ? 0.32 : 0.12), depth + 0.08, 0);
  g.add(cab);
  if (cls === 'freighter') {
    for (let i = 0; i < 3; i++) {
      const box = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.07, beam * 0.7), new THREE.MeshStandardMaterial({ color: [0x6d6a63, 0x8a8478, 0x5b5f66][i], roughness: 0.7 }));
      box.position.set(len * (0.02 + i * 0.13) - len * 0.08, depth + 0.07, 0);
      g.add(box);
    }
  }
  if (opts.lights !== false) {
    const lamp = (color: number, x: number, y: number, z: number, r = 0.016) => {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 10, 10), new THREE.MeshBasicMaterial({ color }));
      m.position.set(x, y, z);
      g.add(m);
    };
    lamp(0xfff6e0, -len * 0.12, depth + 0.2, 0, 0.018); // masthead
    lamp(0xff4d4d, len * 0.2, depth + 0.05, -beam / 2);
    lamp(0x4dff9a, len * 0.2, depth + 0.05, beam / 2);
  }
  return g;
}

// ---------------------------------------------------------------- the component

export default function Strait3D(p: Strait3DProps) {
  const { height = 420, fill = false, variant = 'table' } = p;
  const host = useRef<HTMLDivElement>(null);
  const state = useRef<{ update?: (p: Strait3DProps) => void }>({});

  useEffect(() => {
    const el = host.current!;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const H = () => (fill ? el.clientHeight || 400 : Math.min(height, el.clientHeight || height));
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    } catch {
      el.textContent = 'The 3D view needs WebGL; the chart shows the same strait.';
      return;
    }
    renderer.setPixelRatio(Math.min(1.75, window.devicePixelRatio || 1));
    renderer.setSize(el.clientWidth, H());
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const fogColor = new THREE.Color(0x07090e);
    scene.fog = new THREE.FogExp2(fogColor, variant === 'hero' ? 0.032 : 0.028);
    const camera = new THREE.PerspectiveCamera(variant === 'hero' ? 38 : 40, el.clientWidth / H(), 0.1, 200);
    const fit = () => {
      const k = Math.max(1, 1.4 / camera.aspect);
      if (variant === 'hero') camera.position.set(0, 2.6, 11.5 * Math.max(1, 1.1 / camera.aspect));
      else camera.position.set(0, 6.6 * k, 6.2 * k);
      camera.lookAt(0, 0, variant === 'hero' ? 0 : 0.5);
    };
    fit();

    const moonDir = new THREE.Vector3(-0.35, 0.32, -1).normalize();
    // sky dome and stars
    const sky = new THREE.Mesh(
      new THREE.SphereGeometry(90, 32, 16),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        depthWrite: false,
        fog: false,
        uniforms: { uTop: { value: new THREE.Color(0x020306) }, uHorizon: { value: new THREE.Color(0x141821) }, uMoonDir: { value: moonDir } },
        vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
        fragmentShader: SKY_FRAG,
      }),
    );
    scene.add(sky);
    const starGeo = new THREE.BufferGeometry();
    const stars: number[] = [];
    for (let i = 0; i < 900; i++) {
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(1 - Math.random() * 0.9);
      stars.push(80 * Math.sin(ph) * Math.cos(th), 80 * Math.cos(ph) + 2, 80 * Math.sin(ph) * Math.sin(th));
    }
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(stars, 3));
    const starField = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xe9e4d8, size: 0.16, sizeAttenuation: true, transparent: true, opacity: 0.7, fog: false }));
    scene.add(starField);

    scene.add(new THREE.HemisphereLight(0x8090a8, 0x05070a, variant === 'hero' ? 0.55 : 0.85));
    if (variant !== 'hero') {
      const key = new THREE.DirectionalLight(0xffe2b8, 1.1); // a warm key from the viewer's side, so hulls read
      key.position.set(4, 7, 9);
      scene.add(key);
    }
    const moon = new THREE.DirectionalLight(0xe8e2d4, 1.6);
    moon.position.copy(moonDir).multiplyScalar(20);
    scene.add(moon);

    // the sea
    const seaGeo = new THREE.PlaneGeometry(90, 90, 220, 220);
    seaGeo.rotateX(-Math.PI / 2);
    const seaMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(0x040a12) },
        uShallow: { value: new THREE.Color(0x10202e) },
        uSky: { value: new THREE.Color(0x1b2230) },
        uMoonDir: { value: variant === 'hero' ? moonDir : new THREE.Vector3(-0.9, 0.45, -0.6).normalize() },
        uMoonColor: { value: new THREE.Color(0xf3ead6) },
        uFog: { value: fogColor },
        uSpecK: { value: variant === 'hero' ? 1 : 0.35 },
        uFoamK: { value: variant === 'hero' ? 1 : 0.3 },
      },
      vertexShader: SEA_VERT,
      fragmentShader: SEA_FRAG,
    });
    const sea = new THREE.Mesh(seaGeo, seaMat);
    sea.position.y = -0.06;
    scene.add(sea);

    // the chart: hairlines, brass corner ticks and labels
    const chart = new THREE.Group();
    if (variant === 'table') scene.add(chart);
    const lines: number[] = [];
    const lo = ORIGIN - CELL / 2;
    const hi = lo + 4 * CELL;
    for (let i = 0; i <= 4; i++) {
      const v = lo + i * CELL;
      lines.push(lo, 0.02, v, hi, 0.02, v, v, 0.02, lo, v, 0.02, hi);
    }
    chart.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3)), new THREE.LineBasicMaterial({ color: C.line, transparent: true, opacity: 0.22 })));
    const ticks: number[] = [];
    const t = 0.12;
    for (let i = 0; i <= 4; i++)
      for (let j = 0; j <= 4; j++) {
        const x = lo + i * CELL;
        const z = lo + j * CELL;
        ticks.push(x - t, 0.025, z, x + t, 0.025, z, x, 0.025, z - t, x, 0.025, z + t);
      }
    chart.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3)), new THREE.LineBasicMaterial({ color: C.trim, transparent: true, opacity: 0.9 })));
    // frame: a double hairline
    const frame = (pad: number, op: number) => {
      const a = lo - pad;
      const b = hi + pad;
      chart.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(a, 0.02, a), new THREE.Vector3(b, 0.02, a), new THREE.Vector3(b, 0.02, b), new THREE.Vector3(a, 0.02, b)]), new THREE.LineBasicMaterial({ color: C.line, transparent: true, opacity: op })));
    };
    frame(0.0, 0.5);
    frame(0.14, 0.14);
    for (let i = 0; i < 4; i++) {
      const row = label('ABCD'[i]);
      row.position.copy(at(i, -1)).setY(0.12).add(new THREE.Vector3(0.25, 0, 0));
      chart.add(row);
      const col = label(String(i + 1));
      col.position.copy(at(-1, i)).setY(0.12).add(new THREE.Vector3(0, 0, 0.25));
      chart.add(col);
    }

    // the lane in play: a soft band with two bright brass edges
    const lane = new THREE.Group();
    const bandMat = new THREE.MeshBasicMaterial({ color: C.lane, transparent: true, opacity: 0.08, depthWrite: false, blending: THREE.AdditiveBlending });
    const band = new THREE.Mesh(new THREE.PlaneGeometry(CELL * 4, CELL * 0.98), bandMat);
    band.rotation.x = -Math.PI / 2;
    lane.add(band);
    const edgeMat = new THREE.MeshBasicMaterial({ color: C.lane });
    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(new THREE.BoxGeometry(CELL * 4, 0.006, 0.014), edgeMat);
      e.position.z = (s * CELL * 0.98) / 2;
      lane.add(e);
    }
    lane.position.y = 0.03;
    chart.add(lane);

    // the verdict pulse: a ring of light that runs down the lane
    const pulse = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.26, 48), new THREE.MeshBasicMaterial({ color: C.pass, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    pulse.rotation.x = -Math.PI / 2;
    pulse.position.y = 0.05;
    chart.add(pulse);
    let pulseAt = -10;

    // the patrol cutter and its searchlight
    const cutter = boat('freighter', { hull: 0x3a3d44, accent: 0xffffff });
    cutter.scale.setScalar(1.25);
    chart.add(cutter);
    const beam = new THREE.SpotLight(0xffffff, 0, 14, Math.PI / 10, 0.6, 1.2);
    chart.add(beam);
    chart.add(beam.target);
    const coneMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(0xffffff) }, uAlpha: { value: 0 } },
      vertexShader: 'varying float vY; void main(){ vY = uv.y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 uColor; uniform float uAlpha; varying float vY; void main(){ gl_FragColor = vec4(uColor, uAlpha * pow(vY, 1.6)); }',
    });
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.85, 2.4, 32, 1, true), coneMat);
    chart.add(cone);

    const fleet = new THREE.Group();
    scene.add(fleet);
    const flares = new THREE.Group();
    chart.add(flares);
    let props: Strait3DProps = { ...p };
    let lastStamp: string | null = null;

    // hero: boats drifting through the night
    const drifters: { m: THREE.Group; speed: number; lane: number; off: number }[] = [];
    if (variant === 'hero') {
      const classes = ['freighter', 'skiff', 'runner', 'skiff', 'ghost', 'skiff', 'freighter'];
      classes.forEach((cls, i) => {
        const m = boat(cls, { ghostly: cls === 'ghost' });
        m.scale.setScalar(1.6);
        fleet.add(m);
        drifters.push({ m, speed: 0.22 + (i % 3) * 0.07, lane: -5 + i * 1.7, off: i * 3.1 });
      });
    }

    function rebuild() {
      if (variant === 'hero') return;
      fleet.clear();
      flares.clear();
      const table = props.table;
      const seat = table && props.me !== undefined ? table.seats[props.me] : null;
      if (seat) {
        const accent = ownAccent();
        for (const b of seat.boats) {
          if (!b.alive) continue;
          const m = boat(b.cls, { accent, glow: b.heat > 0 ? C.heat : undefined, ghostly: b.cls === 'ghost' });
          m.scale.setScalar(1.25);
          const pos = at(b.pos.r, b.pos.c);
          const same = seat.boats.filter((x) => x.alive && x.pos.r === b.pos.r && x.pos.c === b.pos.c);
          const k = same.indexOf(b);
          pos.z += (k - (same.length - 1) / 2) * 0.34;
          m.position.copy(pos);
          m.rotation.y = b.grounded ? 0.6 : 0;
          m.userData.phase = (b.id + 1) * 1.7;
          m.userData.tilt = b.grounded ? 0.2 : 0;
          fleet.add(m);
          const tag = label(String(b.id + 1), 'rgba(242,239,232,0.95)', 40);
          tag.position.copy(pos).setY(0.7);
          tag.scale.set(0.42, 0.21, 1);
          fleet.add(tag);
          if (b.heat > 0) {
            const glow = new THREE.PointLight(C.heat, 1.4, 1.6);
            glow.position.copy(pos).setY(0.3);
            fleet.add(glow);
          }
        }
      }
      for (const s of props.spotted ?? []) {
        if (s.seat === props.me) continue;
        const pos = at(s.r, s.c);
        const ghost = boat('skiff', { hull: 0x2a1512, accent: C.spotted, glow: C.spotted, lights: false });
        ghost.scale.setScalar(1.2);
        ghost.position.copy(pos);
        flares.add(ghost);
        const flare = new THREE.PointLight(C.spotted, 3.5, 3.2);
        flare.position.copy(pos).setY(1.4);
        flares.add(flare);
        const pillar = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.06, 2.4, 12, 1, true), new THREE.MeshBasicMaterial({ color: C.spotted, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
        pillar.position.copy(pos).setY(1.2);
        flares.add(pillar);
      }
      const ln = props.sweepLane ?? props.highlightLane;
      lane.visible = ln !== null && ln !== undefined;
      if (lane.visible) {
        const isRow = ln! < 4;
        lane.rotation.y = isRow ? 0 : Math.PI / 2;
        lane.position.x = isRow ? 0 : ORIGIN + (ln! - 4) * CELL;
        lane.position.z = isRow ? ORIGIN + ln! * CELL : 0;
        const col = props.stamp === 'PASS' ? C.pass : props.stamp === 'SEIZED' ? C.seized : C.lane;
        bandMat.color.set(col);
        edgeMat.color.set(col);
      }
      if (props.stamp && props.stamp !== lastStamp) {
        pulseAt = clock.getElapsedTime();
        (pulse.material as THREE.MeshBasicMaterial).color.set(props.stamp === 'PASS' ? C.pass : C.seized);
      }
      lastStamp = props.stamp ?? null;
    }

    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(el.clientWidth, H()), 0.55, 0.55, 0.82);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    const clock = new THREE.Clock();
    rebuild();
    state.current.update = (np) => {
      props = { ...props, ...np };
      rebuild();
    };

    let raf = 0;
    let visible = true;
    const io = new IntersectionObserver(([e]) => {
      visible = e.isIntersecting;
      if (visible && !raf) raf = requestAnimationFrame(tick);
    });
    io.observe(el);
    function tick() {
      raf = 0;
      if (!visible || document.hidden) return;
      const time = clock.getElapsedTime();
      const tt = reduced ? 0 : time;
      seaMat.uniforms.uTime.value = tt;
      starField.rotation.y = tt * 0.004;
      fleet.children.forEach((m) => {
        if (m instanceof THREE.Group) {
          m.position.y = Math.sin(tt * 1.3 + (m.userData.phase ?? 0)) * 0.025;
          m.rotation.z = Math.sin(tt * 0.9 + (m.userData.phase ?? 0)) * 0.03 + (m.userData.tilt ?? 0);
        }
      });
      for (const d of drifters) {
        const x = ((tt * d.speed + d.off) % 26) - 13;
        d.m.position.set(x, Math.sin(tt * 1.2 + d.off) * 0.04, d.lane);
        d.m.rotation.z = Math.sin(tt + d.off) * 0.04;
      }
      // the sweep: the cutter runs the lane, its light on the water
      const ln = props.sweepLane;
      if (ln !== null && ln !== undefined) {
        const isRow = ln < 4;
        const u = reduced ? 0.5 : (Math.sin(tt * 0.8) + 1) / 2;
        const along = ORIGIN - CELL * 0.4 + u * CELL * 3.8;
        const x = isRow ? along : ORIGIN + (ln - 4) * CELL;
        const z = isRow ? ORIGIN + ln * CELL : along;
        cutter.visible = true;
        cutter.position.set(isRow ? x : x + CELL * 0.75, 0, isRow ? z - CELL * 0.75 : z);
        cutter.rotation.y = isRow ? 0 : -Math.PI / 2;
        const col = props.stamp === 'PASS' ? C.pass : props.stamp === 'SEIZED' ? C.seized : 0xfff8ec;
        beam.intensity = 26;
        beam.color.set(col);
        beam.position.set(cutter.position.x, 2.4, cutter.position.z);
        beam.target.position.set(x, 0, z);
        cone.position.set((cutter.position.x + x) / 2, 1.2, (cutter.position.z + z) / 2);
        cone.lookAt(x, 0, z);
        cone.rotateX(Math.PI / 2);
        coneMat.uniforms.uColor.value.set(col);
        coneMat.uniforms.uAlpha.value = 0.16;
      } else {
        cutter.visible = false;
        beam.intensity = 0;
        coneMat.uniforms.uAlpha.value = 0;
      }
      // the verdict pulse
      const since = time - pulseAt;
      const pm = pulse.material as THREE.MeshBasicMaterial;
      if (since < 2.2 && lane.visible) {
        const k = since / 2.2;
        const isRow = (props.sweepLane ?? props.highlightLane)! < 4;
        const along = ORIGIN - CELL / 2 + k * CELL * 4;
        pulse.position.x = isRow ? along : lane.position.x;
        pulse.position.z = isRow ? lane.position.z : along;
        pulse.scale.setScalar(1 + k * 2.5);
        pm.opacity = (1 - k) * 0.9;
      } else pm.opacity = 0;
      if (variant === 'hero') {
        camera.position.x = Math.sin(tt * 0.05) * 1.6;
        camera.lookAt(0, 0.2, 0);
      } else {
        camera.position.x = reduced ? 0 : Math.sin(tt * 0.06) * 0.45;
        camera.lookAt(0, 0, 0.5);
      }
      composer.render();
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    const onVis = () => {
      if (!document.hidden && visible && !raf) raf = requestAnimationFrame(tick);
    };
    document.addEventListener('visibilitychange', onVis);
    const onResize = () => {
      const h = H();
      renderer.setSize(el.clientWidth, h);
      composer.setSize(el.clientWidth, h);
      camera.aspect = el.clientWidth / h;
      camera.updateProjectionMatrix();
      fit();
    };
    const ro = new ResizeObserver(onResize);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      composer.dispose();
      renderer.dispose();
      el.innerHTML = '';
    };
  }, [height, fill, variant]);

  useEffect(() => {
    state.current.update?.(p);
  }, [p.table, p.me, p.highlightLane, p.spotted, p.sweepLane, p.stamp]);

  return (
    <div
      ref={host}
      className={`strait3d ${variant}`}
      style={{ width: '100%', height: fill ? '100%' : height, overflow: 'hidden' }}
      aria-label="The strait at night, in 3D"
      role="img"
    />
  );
}
