// The world: one full-screen night strait that never unloads. Every screen is a camera pose in it, and moving
// between screens flies the camera. The harbour has a lighthouse sweeping the fog, buoys, distant city lights and
// mist; the chart of the strait floats on the water and lights up when a table is on. Your boats are drawn from
// the table in `world`; you pick a boat and its destination right here. A final pass adds grain, a vignette, a
// grade, and the verdict's flash, shake and colour split. Quality steps down on small screens; motion respects
// reduced-motion; rendering stops when the tab is hidden.
import { CLASS_INFO } from '@blockade/engine';
import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { C, CELL, ORIGIN, SEA_FRAG, SEA_VERT, SKY_FRAG, at, boat, label, loadBoatModels, ownAccent, prop } from './Strait3D';
import { type Pose, type WorldState, fx, world } from './worldState';

interface Shot {
  pos: [number, number, number];
  look: [number, number, number];
  fov: number;
  /** Where the look point sits on screen, as a fraction off centre (x right, y down). */
  shift?: [number, number];
}

// the backdrop: a painted horizon wrapped on a 150° arc around the strait (r 110, horizon at y 0)
const BACK_R = 110;
const BACK_ARC = (150 * Math.PI) / 180;
const BACK_H = (BACK_R * BACK_ARC) / (6336 / 2688);
const BACK_TOP = BACK_H * 0.62;
/** A point on the painting, as fractions of its width and height, in the world. */
const onBackdrop = (u: number, v: number, inset = 1) => {
  const a = (u - 0.5) * BACK_ARC;
  return new THREE.Vector3(Math.sin(a) * BACK_R * inset, BACK_TOP - v * BACK_H, -Math.cos(a) * BACK_R * inset);
};
const LIGHTHOUSE = onBackdrop(0.772, 0.434, 0.97);
const SHOWCASE = new THREE.Vector3(-9.5, 0, 3.2);

function shot(pose: Pose, aspect: number): Shot {
  const wide = aspect > 1.1;
  const far = Math.max(1, 1.25 / aspect); // pull back on tall screens so the chart fits
  switch (pose) {
    case 'title':
      return { pos: [0, 1.1, 13], look: [6, 3.2, -40], fov: 44 };
    case 'home':
      return { pos: [-2.2, 1.8, 11.5 * Math.max(1, 1.05 / aspect)], look: [9, 2.8, -30], fov: 44, shift: wide ? [0.06, 0] : [0, 0] };
    case 'play':
    case 'practice':
      return { pos: [6.8, 5.2, 9.5], look: [0.5, 0, 0], fov: 40, shift: wide ? [0.22, 0] : [0, -0.15] };
    case 'table':
    case 'watch':
      return wide
        ? aspect > 1.85
          ? { pos: [0, 13.4, 8.6], look: [0, 0, 0.3], fov: 40, shift: [0, -0.07] } // short laptop windows: lift the chart above the hand
          : { pos: [0, 13.8 * far, 9.8 * far], look: [0, 0, 0.4], fov: 40, shift: [-0.045, -0.1] }
        : { pos: [0, 9.6 * Math.min(far, 2.25), 3.4 * Math.min(far, 2.25)], look: [0, 0, 0.2], fov: 42, shift: [0, -0.01] }; // phones: below the rival strip
    case 'voyage':
      return { pos: [-5, 4.2, 10], look: [2, 0, -6], fov: 40, shift: wide ? [0.2, 0] : [0, 0] };
    case 'ladder':
      return { pos: [4, 1.6, 6], look: [LIGHTHOUSE.x, LIGHTHOUSE.y * 0.8, LIGHTHOUSE.z], fov: 34, shift: wide ? [0.22, 0] : [0, 0] };
    case 'market':
    case 'fleet':
      return { pos: [SHOWCASE.x + 3.4, 2.1, SHOWCASE.z + 4.6], look: [SHOWCASE.x - 0.4, 0.3, SHOWCASE.z], fov: 36, shift: wide ? [0.33, 0] : [0, -0.22] };
    case 'logbook':
      return { pos: [0.5, 15, 3.5], look: [0, 0, -1], fov: 40, shift: wide ? [0.22, 0] : [0, 0] };
    case 'rules':
      return { pos: [4, 3.2, 9], look: [0, 0, 0], fov: 40, shift: wide ? [0.25, 0] : [0, 0] };
  }
}

const FINAL = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uRes: { value: new THREE.Vector2(1, 1) },
    uGrain: { value: 0.055 },
    uVignette: { value: 0.9 },
    uAberration: { value: 0 },
    uFlash: { value: new THREE.Color(0, 0, 0) },
    uFlashAmt: { value: 0 },
  },
  vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime, uGrain, uVignette, uAberration, uFlashAmt;
    uniform vec2 uRes;
    uniform vec3 uFlash;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
    void main() {
      vec2 d = vUv - 0.5;
      float r2 = dot(d, d);
      // a colour split that grows towards the edges, kicked by the verdict
      vec2 off = d * (0.001 + uAberration * 0.018) * (0.4 + r2 * 3.0);
      vec3 col = vec3(texture2D(tDiffuse, vUv + off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv - off).b);
      // grade: cool shadows, warm highlights
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(col * vec3(0.92, 1.0, 1.08), col * vec3(1.06, 1.0, 0.9), smoothstep(0.15, 0.7, l));
      col += uFlash * uFlashAmt * (0.35 + 0.65 * (1.0 - r2 * 2.0));
      col *= 1.0 - smoothstep(0.18, 0.75, r2 * uVignette * 1.6);
      float g = hash(vUv * uRes + fract(uTime) * 91.7) - 0.5;
      col += g * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }`,
};

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

function softDot(size = 128, inner = 'rgba(255,255,255,1)') {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const g = cv.getContext('2d')!;
  const gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gr.addColorStop(0, inner);
  gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A soft beam of light: alpha fades along its length and towards its edges. */
function beamMaterial(color: number, alpha: number) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
    uniforms: { uColor: { value: new THREE.Color(color) }, uAlpha: { value: alpha } },
    vertexShader: 'varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ vUv = uv; vec4 w = modelViewMatrix * vec4(position,1.0); vN = normalize(normalMatrix * normal); vV = normalize(-w.xyz); gl_Position = projectionMatrix * w; }',
    fragmentShader: 'uniform vec3 uColor; uniform float uAlpha; varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ float edge = pow(abs(dot(vN, vV)), 1.5); gl_FragColor = vec4(uColor, uAlpha * pow(vUv.y, 2.2) * edge); }',
  });
}

/** A small brass pill over each of your boats saying how many hulls it counts. */
function hullTag(text: string) {
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 64;
  const g = cv.getContext('2d')!;
  g.fillStyle = 'rgba(8, 9, 12, 0.82)';
  g.strokeStyle = 'rgba(212, 178, 106, 0.85)';
  g.lineWidth = 3;
  g.beginPath();
  (g as any).roundRect ? (g as any).roundRect(28, 8, 200, 48, 24) : g.rect(28, 8, 200, 48);
  g.fill();
  g.stroke();
  g.font = '700 30px "Chakra Petch", "Space Grotesk", system-ui, sans-serif';
  g.fillStyle = '#f3d98f';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text.toUpperCase(), 128, 34);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false }));
}

export default function World() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = host.current!;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const small = Math.min(window.innerWidth, window.innerHeight) < 700;
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: !small, powerPreference: 'high-performance' });
    } catch {
      el.classList.add('no-webgl');
      return;
    }
    const W = () => window.innerWidth;
    const H = () => window.innerHeight;
    renderer.setPixelRatio(Math.min(small ? 1.5 : 1.75, window.devicePixelRatio || 1));
    renderer.setSize(W(), H());
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.92;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const fogColor = new THREE.Color(0x070a10);
    scene.fog = new THREE.FogExp2(fogColor, 0.026);
    const camera = new THREE.PerspectiveCamera(42, W() / H(), 0.1, 260);

    // ------------------------------------------------------------ sky, stars, light
    const moonDir = onBackdrop(0.407, 0.184).normalize(); // matches the painted moon
    const skyDome = new THREE.Mesh(
        new THREE.SphereGeometry(140, 32, 16),
        new THREE.ShaderMaterial({
          side: THREE.BackSide,
          depthWrite: false,
          fog: false,
          uniforms: { uTop: { value: new THREE.Color(0x010205) }, uHorizon: { value: new THREE.Color(0x161b26) }, uMoonDir: { value: moonDir } },
          vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
          fragmentShader: SKY_FRAG,
        }),
      );
    skyDome.renderOrder = -2;
    scene.add(skyDome);
    const starPos: number[] = [];
    for (let i = 0; i < 1400; i++) {
      const th = Math.random() * Math.PI * 2;
      const ph = Math.acos(1 - Math.random() * 0.92);
      starPos.push(120 * Math.sin(ph) * Math.cos(th), 120 * Math.cos(ph) + 3, 120 * Math.sin(ph) * Math.sin(th));
    }
    const stars = new THREE.Points(
      new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3)),
      new THREE.PointsMaterial({ color: 0xe9e4d8, size: 0.22, transparent: true, opacity: 0.75, fog: false }),
    );
    scene.add(stars);
    const hemi = new THREE.HemisphereLight(0x8090a8, 0x05070a, 0.6);
    scene.add(hemi);
    const moon = new THREE.DirectionalLight(0xe8e2d4, 1.5);
    moon.position.copy(moonDir).multiplyScalar(30);
    scene.add(moon);
    const key = new THREE.DirectionalLight(0xffe2b8, 0);
    key.position.set(4, 8, 10);
    scene.add(key);

    // ------------------------------------------------------------ the sea
    const seg = small ? 140 : 240;
    const seaGeo = new THREE.PlaneGeometry(140, 140, seg, seg);
    seaGeo.rotateX(-Math.PI / 2);
    const seaMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(0x030911) },
        uShallow: { value: new THREE.Color(0x0f1f2d) },
        uSky: { value: new THREE.Color(0x1b2332) },
        uMoonDir: { value: moonDir.clone() },
        uMoonColor: { value: new THREE.Color(0xf3ead6) },
        uFog: { value: fogColor },
        uSpecK: { value: 1 },
        uFoamK: { value: 1 },
      },
      vertexShader: SEA_VERT,
      fragmentShader: SEA_FRAG,
    });
    const sea = new THREE.Mesh(seaGeo, seaMat);
    sea.position.y = -0.06;
    scene.add(sea);

    // ------------------------------------------------------------ the harbour: lighthouse, rocks, buoys, city, mist
    const lh = new THREE.Group();
    lh.position.copy(LIGHTHOUSE);
    scene.add(lh);
    const tower = new THREE.Group(); // the painted lighthouse stands in for this; kept for a fallback
    
    const stone = new THREE.MeshStandardMaterial({ color: 0x14161b, roughness: 0.95 });
    for (let i = 0; i < 9; i++) {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(0.9 + Math.random() * 1.4, 0), stone);
      const a = (i / 9) * Math.PI * 2;
      rock.position.set(Math.cos(a) * (1.6 + Math.random()), -0.3, Math.sin(a) * (1.6 + Math.random()));
      rock.rotation.set(Math.random() * 3, Math.random() * 3, 0);
      tower.add(rock);
    }
    const bands = [0xd9d4c8, 0x7a2a26, 0xd9d4c8, 0x7a2a26];
    bands.forEach((col, i) => {
      const seg = new THREE.Mesh(new THREE.CylinderGeometry(0.72 - (i + 1) * 0.07, 0.72 - i * 0.07, 1.6, 24), new THREE.MeshStandardMaterial({ color: col, roughness: 0.6 }));
      seg.position.y = 0.8 + i * 1.6;
      tower.add(seg);
    });
    const gallery = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.62, 0.12, 24), new THREE.MeshStandardMaterial({ color: 0x1a1b1f, metalness: 0.6, roughness: 0.4 }));
    gallery.position.y = 6.5;
    tower.add(gallery);
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xfff1cf });
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.28, 20, 20), lampMat);
    lamp.position.y = 6.95;
    tower.add(lamp);
    const roof = new THREE.Mesh(new THREE.ConeGeometry(0.5, 0.6, 24), new THREE.MeshStandardMaterial({ color: 0x1a1b1f, metalness: 0.5 }));
    roof.position.y = 7.5;
    tower.add(roof);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: softDot(), color: 0xffe9b8, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
    halo.scale.set(9, 9, 1);
    halo.position.y = 0;
    lh.add(halo);
    const sweep = new THREE.Group();
    sweep.position.y = 0;
    lh.add(sweep);
    for (const s of [1, -1]) {
      const b = new THREE.Mesh(new THREE.ConeGeometry(7, 90, 32, 1, true), beamMaterial(0xffe7b0, 0.16));
      b.rotation.z = (s * Math.PI) / 2;
      b.position.x = (s * 90) / 2;
      sweep.add(b);
    }
    const lhLight = new THREE.PointLight(0xffe2a8, 0, 30, 1.6);
    lhLight.position.y = 7;
    lh.add(lhLight);

    // buoys around the strait
    const buoys: { g: THREE.Group; lampMat: THREE.MeshBasicMaterial; phase: number; color: number }[] = [];
    const buoyAt: [number, number, number][] = [
      [-6.4, -5.6, 0xff4d4d], [6.4, -5.6, 0x4dff9a], [-7, 1, 0xff4d4d], [7, 1.2, 0x4dff9a], [-5.8, 6.6, 0xff4d4d], [5.8, 6.6, 0x4dff9a], [-3, -12, 0xffd27a], [9, -12, 0xffd27a],
    ];
    for (const [x, z, color] of buoyAt) {
      const g = new THREE.Group();
      const body = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.22, 0.5, 12), new THREE.MeshStandardMaterial({ color: color === 0xff4d4d ? 0x5a1c1c : color === 0x4dff9a ? 0x18432c : 0x4a3a1a, roughness: 0.6 }));
      body.position.y = 0.15;
      g.add(body);
      const lm = new THREE.MeshBasicMaterial({ color });
      const l = new THREE.Mesh(new THREE.SphereGeometry(0.06, 10, 10), lm);
      l.position.y = 0.5;
      g.add(l);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: softDot(64), color, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending }));
      glow.scale.set(0.42, 0.42, 1);
      glow.position.y = 0.5;
      g.add(glow);
      g.position.set(x, 0, z);
      scene.add(g);
      buoys.push({ g, lampMat: lm, phase: Math.random() * 6, color });
    }

    // the city across the water: a line of warm windows, a few red masts
    const city: number[] = [];
    const cityCol: number[] = [];
    for (let i = 0; i < 700; i++) {
      const x = -90 + Math.random() * 180;
      const tall = Math.random() < 0.15;
      city.push(x, 0.2 + Math.random() * (tall ? 4 : 1.4), -62 - Math.random() * 6);
      const c = new THREE.Color().setHSL(0.1 + Math.random() * 0.04, 0.6, 0.55 + Math.random() * 0.25);
      cityCol.push(c.r, c.g, c.b);
    }
    const cityGeo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(city, 3)).setAttribute('color', new THREE.Float32BufferAttribute(cityCol, 3));
    const cityPts = new THREE.Points(cityGeo, new THREE.PointsMaterial({ size: 0.28, vertexColors: true, transparent: true, opacity: 0.85, fog: false, map: softDot(32), depthWrite: false, blending: THREE.AdditiveBlending }));
    // scene.add(cityPts): the painted horizon carries the city now
    const backTex = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}art/${small ? 'horizon-2k' : 'horizon'}.jpg`);
    backTex.colorSpace = THREE.SRGBColorSpace;
    backTex.wrapS = THREE.RepeatWrapping;
    backTex.repeat.x = -1; // seen from inside the arc
    backTex.anisotropy = 4;
    const backdrop = new THREE.Mesh(
      new THREE.CylinderGeometry(BACK_R, BACK_R, BACK_H, 128, 1, true, Math.PI - BACK_ARC / 2, BACK_ARC),
      new THREE.MeshBasicMaterial({ map: backTex, side: THREE.BackSide, fog: false, depthWrite: false, toneMapped: false }),
    );
    backdrop.position.y = BACK_TOP - BACK_H / 2;
    backdrop.renderOrder = -1;
    scene.add(backdrop);

    // mist drifting low over the water
    const mistTex = softDot(128, 'rgba(200,210,225,0.55)');
    const mist: THREE.Sprite[] = [];
    for (let i = 0; i < (small ? 18 : 34); i++) {
      const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: mistTex, color: 0x9aa6b8, transparent: true, opacity: 0.05 + Math.random() * 0.05, depthWrite: false }));
      const s = 7 + Math.random() * 10;
      m.scale.set(s * 1.8, s * 0.6, 1);
      m.position.set(-26 + Math.random() * 52, 0.4 + Math.random() * 1.4, -26 + Math.random() * 36);
      m.userData.v = 0.15 + Math.random() * 0.3;
      scene.add(m);
      mist.push(m);
    }

    // the showcase: your flagship on a turntable under a work lamp (market, fleet)
    const show = new THREE.Group();
    show.position.copy(SHOWCASE);
    scene.add(show);
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(1.25, 1.35, 0.14, 48), new THREE.MeshStandardMaterial({ color: 0x15171c, metalness: 0.7, roughness: 0.35 }));
    plinth.position.y = 0.04;
    show.add(plinth);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.3, 0.012, 8, 96), new THREE.MeshBasicMaterial({ color: C.trim }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.12;
    show.add(ring);
    const turntable = new THREE.Group();
    turntable.position.y = 0.12;
    show.add(turntable);
    const workLamp = new THREE.SpotLight(0xfff0d6, 0, 8, Math.PI / 6, 0.5, 1.4);
    workLamp.position.set(0.6, 3.2, 0.8);
    workLamp.target = turntable;
    show.add(workLamp);
    let showAccent = -1;
    const dressShowcase = () => {
      const a = S?.paint ?? ownAccent();
      if (a === showAccent) return;
      showAccent = a;
      turntable.clear();
      const m = boat('freighter', { accent: a });
      m.scale.setScalar(1.25);
      turntable.add(m);
    };

    // ------------------------------------------------------------ the chart
    const chart = new THREE.Group();
    scene.add(chart);
    const chartMats: { m: THREE.Material & { opacity: number }; base: number }[] = [];
    const track = <T extends THREE.Material & { opacity: number }>(m: T, base: number) => {
      m.transparent = true;
      m.depthTest = false; // the chart floats over the swell; waves never poke through it
      chartMats.push({ m, base });
      return m;
    };
    const lo = ORIGIN - CELL / 2;
    const hi = lo + 4 * CELL;
    const lines: number[] = [];
    for (let i = 0; i <= 4; i++) {
      const v = lo + i * CELL;
      lines.push(lo, 0.02, v, hi, 0.02, v, v, 0.02, lo, v, 0.02, hi);
    }
    chart.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(lines, 3)), track(new THREE.LineBasicMaterial({ color: C.line }), 0.22)));
    const ticks: number[] = [];
    for (let i = 0; i <= 4; i++)
      for (let j = 0; j <= 4; j++) {
        const x = lo + i * CELL;
        const z = lo + j * CELL;
        ticks.push(x - 0.12, 0.025, z, x + 0.12, 0.025, z, x, 0.025, z - 0.12, x, 0.025, z + 0.12);
      }
    chart.add(new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(ticks, 3)), track(new THREE.LineBasicMaterial({ color: C.trim }), 0.9)));
    for (const [pad, op] of [[0, 0.5], [0.16, 0.16]] as const) {
      const a = lo - pad;
      const b = hi + pad;
      chart.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(a, 0.02, a), new THREE.Vector3(b, 0.02, a), new THREE.Vector3(b, 0.02, b), new THREE.Vector3(a, 0.02, b)]), track(new THREE.LineBasicMaterial({ color: C.line }), op)));
    }
    // a sheet of dark glass under the grid, so the chart reads as a board on the water
    const sheet = new THREE.Mesh(new THREE.PlaneGeometry(4 * CELL + 0.32, 4 * CELL + 0.32), track(new THREE.MeshBasicMaterial({ color: 0x05080d, depthWrite: false }), 0.55));
    sheet.rotation.x = -Math.PI / 2;
    sheet.position.y = 0.012;
    chart.add(sheet);
    const labels: THREE.Sprite[] = [];
    for (let i = 0; i < 4; i++) {
      const row = label('ABCD'[i]);
      row.position.copy(at(i, -1)).setY(0.12).add(new THREE.Vector3(0.25, 0, 0));
      const col = label(String(i + 1));
      // column numbers sit under row D: above row A the bid plate would cover them
      col.position.copy(at(4, i)).setY(0.12).add(new THREE.Vector3(0, 0, -0.3));
      for (const s of [row, col]) {
        track(s.material as THREE.SpriteMaterial, 1);
        chart.add(s);
        labels.push(s);
      }
    }
    // picking surfaces, the hover cell, targets and the selection ring
    const cells: THREE.Mesh[] = [];
    const cellGeo = new THREE.PlaneGeometry(CELL * 0.98, CELL * 0.98);
    cellGeo.rotateX(-Math.PI / 2);
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) {
        const m = new THREE.Mesh(cellGeo, new THREE.MeshBasicMaterial({ visible: false }));
        m.position.copy(at(r, c)).setY(0.03);
        m.userData = { r, c };
        chart.add(m);
        cells.push(m);
      }
    const hoverMat = new THREE.MeshBasicMaterial({ color: C.trim, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const hover = new THREE.Mesh(cellGeo, hoverMat);
    hover.position.y = 0.035;
    chart.add(hover);
    const targetsG = new THREE.Group();
    chart.add(targetsG);
    const selRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.47, 48), new THREE.MeshBasicMaterial({ color: C.trim, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }));
    selRing.rotation.x = -Math.PI / 2;
    selRing.position.y = 0.04;
    selRing.visible = false;
    chart.add(selRing);

    // the lane in play
    const lane = new THREE.Group();
    const bandMat = new THREE.MeshBasicMaterial({ color: C.lane, transparent: true, opacity: 0.09, depthWrite: false, blending: THREE.AdditiveBlending });
    const band = new THREE.Mesh(new THREE.PlaneGeometry(CELL * 4, CELL * 0.98), bandMat);
    band.rotation.x = -Math.PI / 2;
    lane.add(band);
    const edgeMat = new THREE.MeshBasicMaterial({ color: C.lane });
    for (const s of [-1, 1]) {
      const e = new THREE.Mesh(new THREE.BoxGeometry(CELL * 4, 0.006, 0.016), edgeMat);
      e.position.z = (s * CELL * 0.98) / 2;
      lane.add(e);
    }
    lane.position.y = 0.03;
    chart.add(lane);
    const pulse = new THREE.Mesh(new THREE.RingGeometry(0.2, 0.26, 48), new THREE.MeshBasicMaterial({ color: C.pass, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    pulse.rotation.x = -Math.PI / 2;
    pulse.position.y = 0.05;
    chart.add(pulse);
    let pulseAt = -10;

    // the patrol cutter and its searchlight
    const cutter = new THREE.Group();
    const dressCutter = () => {
      cutter.clear();
      const m = boat('cutter', {}); // the patrol model when loaded; the drawn hull otherwise
      cutter.add(m);
    };
    dressCutter();
    cutter.scale.setScalar(1.25);
    chart.add(cutter);
    const search = new THREE.SpotLight(0xffffff, 0, 14, Math.PI / 10, 0.6, 1.2);
    chart.add(search, search.target);
    const coneMat = beamMaterial(0xffffff, 0);
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.85, 2.4, 32, 1, true), coneMat);
    chart.add(cone);

    const fleet = new THREE.Group();
    scene.add(fleet);
    const flares = new THREE.Group();
    chart.add(flares);

    // boats crossing the strait when no table is on
    const drifters: { m: THREE.Group; speed: number; z: number; off: number; cls: string }[] = [];
    ['freighter', 'skiff', 'runner', 'skiff', 'ghost', 'freighter', 'skiff'].forEach((cls, i) => {
      const m = boat(cls, { ghostly: cls === 'ghost' });
      m.scale.setScalar(1.6);
      scene.add(m);
      drifters.push({ m, speed: 0.2 + (i % 3) * 0.07, z: -9 + i * 2.6, off: i * 4.3, cls });
    });

    const poolGeo = new THREE.PlaneGeometry(1.5, 1.5);
    poolGeo.rotateX(-Math.PI / 2);
    const poolMat = new THREE.MeshBasicMaterial({ map: softDot(128, 'rgba(255,200,120,1)'), color: 0xffc27a, transparent: true, opacity: 0.32, depthWrite: false, blending: THREE.AdditiveBlending });

    // ------------------------------------------------------------ reading the world state
    let S: WorldState = world.get();
    let lastStamp: string | null = null;
    let lastTable: unknown = undefined;
    let lastSpot: unknown = undefined;
    const clock = new THREE.Clock();
    // motion between table states: boats sail from where they were, lost boats sink, a new bid washes its lane
    let lastSeed: number | null = null;
    let gameT = 0;
    let freezeUntil = -1;
    // where each of your boats points: it keeps the heading it sailed in (snapped to the grid) until it moves again
    const headings = new Map<number, number>();
    const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
    let lastBidKey = '';
    let bandFlashAt = -10;
    const wakes: { m: THREE.Mesh; t0: number }[] = [];
    const sinking: { m: THREE.Group; t0: number; x: number; z: number }[] = [];
    const wakeGeo = new THREE.RingGeometry(0.12, 0.16, 32);
    wakeGeo.rotateX(-Math.PI / 2);
    const splash = (x: number, z: number, size = 1) => {
      const m = new THREE.Mesh(wakeGeo, new THREE.MeshBasicMaterial({ color: 0xcfe6ff, transparent: true, opacity: 0.5, depthWrite: false, blending: THREE.AdditiveBlending }));
      m.position.set(x, 0.04, z);
      m.userData.size = size;
      scene.add(m);
      wakes.push({ m, t0: clock.getElapsedTime() });
      if (wakes.length > 60) scene.remove(wakes.shift()!.m);
    };
    // spray thrown up along the swept lane when the verdict lands
    const SPRAY = 260;
    const sprayPos = new Float32Array(SPRAY * 3);
    const sprayVel = new Float32Array(SPRAY * 3);
    const sprayGeo = new THREE.BufferGeometry();
    sprayGeo.setAttribute('position', new THREE.BufferAttribute(sprayPos, 3));
    const sprayMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.16, map: softDot(64), transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const spray = new THREE.Points(sprayGeo, sprayMat);
    spray.frustumCulled = false;
    scene.add(spray);
    let sprayAt = -10;
    function burst(ln: number, color: number) {
      sprayMat.color.set(color).lerp(new THREE.Color(0xffffff), 0.35);
      for (let i = 0; i < SPRAY; i++) {
        const along = ORIGIN - CELL / 2 + Math.random() * CELL * 4;
        const across = (Math.random() - 0.5) * CELL * 0.8;
        const isRow = ln < 4;
        const x = isRow ? along : ORIGIN + (ln - 4) * CELL + across;
        const z = isRow ? ORIGIN + ln * CELL + across : along;
        sprayPos.set([x, 0.05, z], i * 3);
        const up = 1.6 + Math.random() * 2.6;
        sprayVel.set([(Math.random() - 0.5) * 1.2, up, (Math.random() - 0.5) * 1.2], i * 3);
      }
      sprayGeo.attributes.position.needsUpdate = true;
      sprayAt = clock.getElapsedTime();
      if (!reduced) for (let k = 0; k < 8; k++) {
        const along = ORIGIN - CELL / 2 + (k + 0.5) * (CELL / 2);
        const isRow = ln < 4;
        splash(isRow ? along : ORIGIN + (ln - 4) * CELL, isRow ? ORIGIN + ln * CELL : along, 1.7);
      }
    }
    function rebuild() {
      if (S.table !== lastTable || S.spotted !== lastSpot) {
        lastTable = S.table;
        lastSpot = S.spotted;
        const sameGame = !!S.table && S.table.seed === lastSeed;
        const was = new Map<number, { pos: THREE.Vector3; cls: string; rotY: number }>();
        if (sameGame)
          fleet.children.forEach((m) => {
            if (m instanceof THREE.Group && m.userData.boatId !== undefined) was.set(m.userData.boatId, { pos: m.position.clone(), cls: m.userData.cls, rotY: m.rotation.y });
          });
        if (!sameGame) headings.clear();
        lastSeed = S.table?.seed ?? null;
        fleet.clear();
        flares.clear();
        const seat = S.table && S.me >= 0 ? S.table.seats[S.me] : null;
        if (seat) {
          const accent = ownAccent();
          for (const b of seat.boats) {
            if (!b.alive) continue;
            const m = boat(b.cls, { accent, glow: b.heat > 0 ? C.heat : undefined, ghostly: b.cls === 'ghost' });
            m.scale.setScalar(1.25);
            const pos = at(b.pos.r, b.pos.c);
            const same = seat.boats.filter((x) => x.alive && x.pos.r === b.pos.r && x.pos.c === b.pos.c);
            // boats sharing a cell sit side by side: across their length, whichever way they point
            const head = headings.get(b.id) ?? 0;
            const off = (same.indexOf(b) - (same.length - 1) / 2) * 0.34;
            if (Math.abs(Math.sin(head)) > 0.7) pos.x += off;
            else pos.z += off;
            const before = was.get(b.id);
            m.position.copy(before ? before.pos.setY(0) : pos);
            m.rotation.y = before ? before.rotY : head;
            m.userData = { phase: (b.id + 1) * 1.7, tilt: b.grounded ? 0.2 : 0, boatId: b.id, home: pos.clone(), cls: b.cls, rest: head + (b.grounded ? 0.6 : 0) };
            fleet.add(m);
            // a warm pool of lantern light on the water under each of your boats; it follows the boat
            const pool = new THREE.Mesh(poolGeo, poolMat);
            pool.position.copy(m.position).setY(0.015);
            pool.userData = { follow: b.id, y: 0.015 };
            fleet.add(pool);
            const hulls = CLASS_INFO[b.cls as keyof typeof CLASS_INFO]?.hull ?? 0;
            const tag = hullTag(`${hulls} hull${hulls === 1 ? '' : 's'}`);
            // the tag sits on the near side of the boat, so boats on the far row keep theirs on the board
            tag.position.copy(m.position).setY(0.42);
            tag.position.z += 0.34;
            tag.scale.set(1.0, 0.25, 1);
            tag.userData = { follow: b.id, y: 0.42, dz: 0.34 };
            fleet.add(tag);
            if (b.heat > 0) {
              const glow = new THREE.PointLight(C.heat, 1.4, 1.6);
              glow.position.copy(m.position).setY(0.3);
              glow.userData = { follow: b.id, y: 0.3 };
              fleet.add(glow);
            }
          }
          // a boat you had a moment ago and have no longer goes down where it was
          for (const [id, w] of was)
            if (!seat.boats[id]?.alive) {
              const m = boat(w.cls, { accent, ghostly: w.cls === 'ghost' });
              m.scale.setScalar(1.25);
              m.position.copy(w.pos);
              scene.add(m);
              sinking.push({ m, t0: clock.getElapsedTime(), x: w.pos.x, z: w.pos.z });
              splash(w.pos.x, w.pos.z, 2.2);
            }
        }
        const tb = S.table;
        if (tb) {
          const done = tb.phase === 'finished';
          if (done)
            for (const r of tb.reefs ?? []) {
              const m = prop('reef', 0.9);
              if (!m) break;
              m.position.copy(at(r.r, r.c)).add(new THREE.Vector3(0.45, -0.05, -0.4));
              m.rotation.y = (r.r * 4 + r.c) * 1.3;
              flares.add(m);
            }
          for (const cv of tb.coves ?? []) {
            if (!done && !(cv.claimed && cv.by?.seat === S.me)) continue;
            const m = prop('crate', 0.42);
            if (!m) break;
            m.position.copy(at(cv.pos.r, cv.pos.c)).add(new THREE.Vector3(-0.5, 0.02, 0.45));
            m.rotation.y = 0.5;
            flares.add(m);
            const gl = new THREE.PointLight(0xffc46b, 1.2, 1.4);
            gl.position.copy(m.position).setY(0.4);
            flares.add(gl);
          }
        }
        for (const s of S.spotted) {
          if (s.seat === S.me) continue;
          const pos = at(s.r, s.c);
          const ghost = boat('smuggler', { glow: C.spotted, lights: false });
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
      }
      const bk = S.table?.bid ? `${S.table.seed}:${S.table.round}:${S.table.bid.q}:${S.table.bid.lane}:${S.table.bid.seat}` : '';
      if (bk && bk !== lastBidKey) {
        bandFlashAt = clock.getElapsedTime();
        if (!S.stamp) {
          pulseAt = bandFlashAt;
          (pulse.material as THREE.MeshBasicMaterial).color.set(C.lane);
        }
      }
      lastBidKey = bk;
      targetsG.clear();
      for (const t of S.targets) {
        const m = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.2, 40), new THREE.MeshBasicMaterial({ color: C.trim, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
        m.rotation.x = -Math.PI / 2;
        m.position.copy(at(t.r, t.c)).setY(0.045);
        targetsG.add(m);
        const fill = new THREE.Mesh(cellGeo, new THREE.MeshBasicMaterial({ color: C.trim, transparent: true, opacity: 0.07, depthWrite: false, blending: THREE.AdditiveBlending }));
        fill.position.copy(at(t.r, t.c)).setY(0.033);
        targetsG.add(fill);
      }
      const ln = S.sweepLane ?? S.highlightLane;
      lane.visible = ln !== null && ln !== undefined;
      if (lane.visible) {
        const isRow = ln! < 4;
        lane.rotation.y = isRow ? 0 : Math.PI / 2;
        lane.position.x = isRow ? 0 : ORIGIN + (ln! - 4) * CELL;
        lane.position.z = isRow ? ORIGIN + ln! * CELL : 0;
        const col = S.stamp === 'PASS' ? C.pass : S.stamp === 'SEIZED' ? C.seized : C.lane;
        bandMat.color.set(col);
        edgeMat.color.set(col);
      }
      if (S.stamp && S.stamp !== lastStamp) {
        freezeUntil = clock.getElapsedTime() + 0.14;
        const ln = S.sweepLane ?? S.highlightLane;
        if (ln !== null && ln !== undefined) burst(ln, S.stamp === 'PASS' ? C.pass : C.seized);
        pulseAt = clock.getElapsedTime();
        (pulse.material as THREE.MeshBasicMaterial).color.set(S.stamp === 'PASS' ? C.pass : C.seized);
        fx.verdict(S.stamp === 'PASS');
      }
      lastStamp = S.stamp;
    }

    // swap in the real boat models when they arrive
    let alive = true;
    loadBoatModels().then(() => {
      if (!alive) return;
      for (const d of drifters) {
        scene.remove(d.m);
        d.m = boat(d.cls, { ghostly: d.cls === 'ghost' });
        d.m.scale.setScalar(1.6);
        scene.add(d.m);
      }
      showAccent = -1;
      dressCutter();
      lastTable = undefined;
      rebuild();
    });

    // ------------------------------------------------------------ camera
    const cur = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 42, sx: 0, sy: 0 };
    const from = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 42, sx: 0, sy: 0 };
    const to = { pos: new THREE.Vector3(), look: new THREE.Vector3(), fov: 42, sx: 0, sy: 0 };
    let flyAt = -10;
    let flyDur = 1.6;
    let lastPose: Pose | null = null;
    const aim = (pose: Pose, instant: boolean) => {
      const s = shot(pose, W() / H());
      to.pos.set(...s.pos);
      to.look.set(...s.look);
      to.fov = s.fov;
      to.sx = s.shift?.[0] ?? 0;
      to.sy = s.shift?.[1] ?? 0;
      if (instant || reduced) {
        Object.assign(cur, { fov: to.fov, sx: to.sx, sy: to.sy });
        cur.pos.copy(to.pos);
        cur.look.copy(to.look);
        flyAt = -10;
        return;
      }
      from.pos.copy(cur.pos);
      from.look.copy(cur.look);
      Object.assign(from, { fov: cur.fov, sx: cur.sx, sy: cur.sy });
      flyAt = clock.getElapsedTime();
      flyDur = from.pos.distanceTo(to.pos) > 12 ? 2.1 : 1.5;
    };
    aim(S.pose, true);
    lastPose = S.pose;

    let pendingDrop: { r: number; c: number } | null = null;
    const unsub = world.subscribe(() => {
      S = world.get();
      if (pendingDrop && S.targets.length) {
        const d = pendingDrop;
        pendingDrop = null;
        if (S.targets.some((t) => t.r === d.r && t.c === d.c)) setTimeout(() => S.onCell?.(d.r, d.c), 0);
      }
      if (S.pose !== lastPose) {
        aim(S.pose, false);
        lastPose = S.pose;
      }
      rebuild();
    });
    rebuild();

    // ------------------------------------------------------------ effects
    let shake = 0;
    let flashAmt = 0;
    let aberr = 0;
    const flashCol = new THREE.Color();
    const unfx = fx.on((f) => {
      if (f.kind === 'shake') shake = Math.max(shake, f.amount);
      if (f.kind === 'flash') {
        flashCol.set(f.color);
        flashAmt = f.amount;
      }
      if (f.kind === 'aberration') aberr = Math.max(aberr, f.amount);
    });

    // ------------------------------------------------------------ post
    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(W(), H()), 0.5, 0.4, 0.85);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    const final = new ShaderPass(FINAL);
    composer.addPass(final);
    const setRes = () => final.uniforms.uRes.value.set(W() * renderer.getPixelRatio(), H() * renderer.getPixelRatio());
    setRes();

    // ------------------------------------------------------------ picking
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const mouse = { x: 0, y: 0 };
    let hoverCell: { r: number; c: number } | null = null;
    const pick = (e: PointerEvent) => {
      ndc.set((e.clientX / W()) * 2 - 1, -(e.clientY / H()) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const boatHit = ray.intersectObjects(fleet.children, true)[0];
      let id: number | undefined;
      for (let o: THREE.Object3D | null = boatHit?.object ?? null; o; o = o.parent) if (o.userData?.boatId !== undefined) { id = o.userData.boatId; break; }
      const cellHit = ray.intersectObjects(cells, false)[0];
      return { boat: id, cell: cellHit ? (cellHit.object.userData as { r: number; c: number }) : null };
    };
    const interactive = () => !!(S.table && (S.onBoat || S.onCell));
    const onMove = (e: PointerEvent) => {
      mouse.x = e.clientX / W() - 0.5;
      mouse.y = e.clientY / H() - 0.5;
      if (!interactive() || e.target !== renderer.domElement) {
        hoverCell = null;
        renderer.domElement.style.cursor = '';
        return;
      }
      const h = pick(e);
      hoverCell = h.cell;
      const can = (h.boat !== undefined && S.onBoat) || (h.cell && (S.targets.some((t) => t.r === h.cell!.r && t.c === h.cell!.c) || (S.myTurn && S.onCell)));
      renderer.domElement.style.cursor = can ? 'pointer' : '';
    };
    const onClick = (e: MouseEvent) => {
      if (!interactive() || e.target !== renderer.domElement) return;
      const h = pick(e as PointerEvent);
      if (h.cell && S.targets.some((t) => t.r === h.cell!.r && t.c === h.cell!.c)) S.onCell?.(h.cell.r, h.cell.c);
      else if (h.boat !== undefined) S.onBoat?.(h.boat);
      else if (h.cell) S.onCell?.(h.cell.r, h.cell.c);
    };
    // drag a boat onto a glowing cell; while a boat is picked, the cell under the pointer shows where it would end
    let down: { x: number; y: number; boat: number } | null = null;
    let dragging = false;
    let swallowClick = false;
    const onDown = (e: PointerEvent) => {
      if (!interactive() || e.target !== renderer.domElement) return;
      const h = pick(e);
      if (h.boat !== undefined && S.onBoat) down = { x: e.clientX, y: e.clientY, boat: h.boat };
    };
    const onDrag = (e: PointerEvent) => {
      if (!down || dragging) return;
      if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) {
        dragging = true;
        if (S.selected !== down.boat) S.onBoat?.(down.boat);
      }
    };
    const onUp = (e: PointerEvent) => {
      if (dragging) {
        const h = pick(e);
        if (h.cell && S.targets.some((t) => t.r === h.cell!.r && t.c === h.cell!.c)) S.onCell?.(h.cell.r, h.cell.c);
        else if (h.cell && S.selected !== down?.boat) pendingDrop = h.cell; // a quick flick: the targets arrive with the pick
        swallowClick = true;
        setTimeout(() => (swallowClick = false), 0);
      }
      down = null;
      dragging = false;
    };
    const onCancel = () => {
      down = null;
      dragging = false;
    };
    const onClickGuard = (e: MouseEvent) => {
      if (swallowClick) e.stopImmediatePropagation();
    };
    renderer.domElement.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onDrag);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    renderer.domElement.addEventListener('click', onClickGuard, true);
    window.addEventListener('pointermove', onMove);
    renderer.domElement.addEventListener('click', onClick);
    // the would-be position: a ghost of the picked boat and a line from where it is
    let ghost: THREE.Group | null = null;
    let ghostKey = '';
    const ghostLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineDashedMaterial({ color: C.trim, dashSize: 0.12, gapSize: 0.08, transparent: true, opacity: 0.8, depthTest: false }));
    ghostLine.visible = false;
    scene.add(ghostLine);

    // ------------------------------------------------------------ the loop
    let raf = 0;
    let ema = 1 / 60;
    let lastCheck = 0;
    let quality = 2;
    let chartK = 0;
    let tableK = 0;
    let lastT = 0;
    let turnK = 0;
    let sweepK = 0;
    const sweepAt = new THREE.Vector3();
    const tmpLook = new THREE.Vector3();
    function tick() {
      raf = 0;
      if (document.hidden) return;
      const time = clock.getElapsedTime();
      const rawDt = time - lastT;
      const dt = Math.min(0.05, rawDt);
      lastT = time;
      // adaptive quality: a slow device sheds pixels, then bloom
      ema = ema * 0.95 + Math.min(0.2, rawDt) * 0.05;
      if (time - lastCheck > 3) {
        lastCheck = time;
        if (ema > 0.03 && quality > 0) {
          quality--;
          if (quality === 1) {
            renderer.setPixelRatio(1);
            composer.setPixelRatio?.(1);
            composer.setSize(W(), H());
            setRes();
          } else bloom.enabled = false;
        }
      }
      // hit-stop: the world holds its breath for a beat when the verdict lands
      if (time > freezeUntil) gameT += dt;
      const tt = reduced ? 0 : gameT;
      seaMat.uniforms.uTime.value = tt;
      stars.rotation.y = tt * 0.003;
      sweep.rotation.y = reduced ? 0.6 : time * 0.55;
      halo.material.opacity = 0.65 + Math.max(0, Math.cos(time * 0.55 * 2)) * 0.35;

      // table presence: the chart brightens, the moon path softens, the key light comes on
      const on = S.table ? 1 : 0;
      tableK += (on - tableK) * Math.min(1, dt * 2.5);
      const chartTarget = S.table ? 1 : S.pose === 'practice' || S.pose === 'play' ? 0.35 : 0;
      chartK += (chartTarget - chartK) * Math.min(1, dt * 2.5);
      for (const { m, base } of chartMats) m.opacity = base * chartK;
      chart.visible = chartK > 0.01;
      seaMat.uniforms.uSpecK.value = 1 - tableK * 0.85;
      seaMat.uniforms.uFoamK.value = 1 - tableK * 0.7;
      key.intensity = tableK * 1.1;

      hemi.intensity = 0.6 + tableK * 0.25;

      for (const b of buoys) {
        b.g.visible = !S.table || Math.abs(b.g.position.z) > 9;
        b.g.position.y = Math.sin(tt * 1.4 + b.phase) * 0.05;
        b.g.rotation.z = Math.sin(tt * 1.1 + b.phase) * 0.08;
        const on = Math.sin(time * 2.2 + b.phase) > 0.55;
        b.lampMat.color.set(on ? b.color : 0x111111);
      }
      for (const m of mist) {
        if (m.userData.op === undefined) m.userData.op = m.material.opacity;
        const high = Math.min(1, Math.max(0, (camera.position.y - 2.5) / 5));
        m.material.opacity = m.userData.op * (1 - tableK) * (1 - high * 0.8);
        m.visible = m.material.opacity > 0.004;
        m.position.x += m.userData.v * dt;
        if (m.position.x > 28) m.position.x = -28;
      }
      for (const d of drifters) {
        const x = ((tt * d.speed + d.off) % 34) - 17;
        d.m.position.set(x, Math.sin(tt * 1.2 + d.off) * 0.04, d.z);
        d.m.rotation.z = Math.sin(tt + d.off) * 0.04;
        d.m.visible = !S.table || Math.abs(d.z) > 6;
      }
      let relayout = false;
      const byId = new Map<number, THREE.Object3D>();
      fleet.children.forEach((m) => {
        if (m instanceof THREE.Group) {
          byId.set(m.userData.boatId, m);
          // sail towards home: quick start, soft arrival; turn into the travel, then settle back
          const home: THREE.Vector3 | undefined = m.userData.home;
          let bank = 0;
          if (home) {
            const dx = home.x - m.position.x;
            const dz = home.z - m.position.z;
            const dist = Math.hypot(dx, dz);
            // a real move (a cell or more) turns the boat; a nudge to make room in a shared cell just slides
            if (dist > 0.5 && m.userData.voyage === undefined) m.userData.voyage = true;
            if (dist > 0.004 && !reduced) {
              const k = Math.min(1, dt * 3.2);
              m.position.x += dx * k;
              m.position.z += dz * k;
              // turn the short way round into the direction of travel
              if (m.userData.voyage) {
                const yaw = Math.atan2(-dz, dx);
                m.rotation.y += wrap(yaw - m.rotation.y) * Math.min(1, dt * 6);
                m.userData.sailed = yaw;
              }
              bank = Math.max(-0.12, Math.min(0.12, -dz * 0.25));
              m.userData.wakeT = (m.userData.wakeT ?? 0) + dt;
              if (dist > 0.08 && m.userData.wakeT > 0.07) {
                m.userData.wakeT = 0;
                splash(m.position.x, m.position.z);
              }
            } else {
              m.position.x = home.x;
              m.position.z = home.z;
              // arrived: keep pointing the way it sailed, squared to the grid, so it never swings back
              if (m.userData.sailed !== undefined) {
                const snapped = Math.round(m.userData.sailed / (Math.PI / 2)) * (Math.PI / 2);
                if (headings.get(m.userData.boatId) !== snapped) relayout = true;
                headings.set(m.userData.boatId, snapped);
                m.userData.rest = snapped + (m.userData.tilt ? 0.6 : 0);
                m.userData.sailed = undefined;
              }
              m.userData.voyage = undefined;
              m.rotation.y += wrap((m.userData.rest ?? 0) - m.rotation.y) * Math.min(1, dt * 3);
            }
          }
          m.position.y = Math.sin(tt * 1.3 + (m.userData.phase ?? 0)) * 0.025 + (m.userData.boatId === S.selected ? 0.12 : 0);
          m.rotation.z = Math.sin(tt * 0.9 + (m.userData.phase ?? 0)) * 0.03 + (m.userData.tilt ?? 0) + bank;
        }
      });
      fleet.children.forEach((o) => {
        const f = o.userData?.follow;
        if (f === undefined) return;
        const b = byId.get(f);
        if (b) o.position.set(b.position.x, o.userData.y, b.position.z + (o.userData.dz ?? 0));
      });
      if (relayout) {
        // a boat now points another way: let shared cells re-seat their boats side by side
        lastTable = undefined;
        rebuild();
      }
      for (let i = wakes.length - 1; i >= 0; i--) {
        const w = wakes[i];
        const k = (time - w.t0) / 1.1;
        if (k >= 1) {
          scene.remove(w.m);
          (w.m.material as THREE.Material).dispose();
          wakes.splice(i, 1);
          continue;
        }
        w.m.scale.setScalar((1 + k * 3) * (w.m.userData.size ?? 1));
        (w.m.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.45;
      }
      for (let i = sinking.length - 1; i >= 0; i--) {
        const sk = sinking[i];
        const k = (time - sk.t0) / 2.4;
        if (k >= 1) {
          scene.remove(sk.m);
          sinking.splice(i, 1);
          continue;
        }
        // a lurch, the bow rises, then it goes under
        sk.m.position.y = -Math.pow(k, 1.6) * 1.1;
        sk.m.rotation.z = Math.min(0.55, k * 1.4);
        sk.m.rotation.x = Math.sin(k * 9) * 0.06 * (1 - k);
        if (Math.random() < dt * 8 * (1 - k)) splash(sk.x + (Math.random() - 0.5) * 0.3, sk.z + (Math.random() - 0.5) * 0.3, 0.6);
      }
      // the spray rises and falls back
      const sk = time - sprayAt;
      if (sk < 1.6 && !reduced) {
        const step = time > freezeUntil ? dt : 0;
        for (let i = 0; i < SPRAY; i++) {
          sprayVel[i * 3 + 1] -= 6.5 * step;
          sprayPos[i * 3] += sprayVel[i * 3] * step;
          sprayPos[i * 3 + 1] = Math.max(0.02, sprayPos[i * 3 + 1] + sprayVel[i * 3 + 1] * step);
          sprayPos[i * 3 + 2] += sprayVel[i * 3 + 2] * step;
        }
        sprayGeo.attributes.position.needsUpdate = true;
        sprayMat.opacity = Math.min(1, (1.6 - sk) / 0.8) * 0.9;
      } else sprayMat.opacity = 0;
      // a new bid washes its lane bright, then it settles
      const wash = Math.exp(-(time - bandFlashAt) * 2.6);
      bandMat.opacity = 0.09 + wash * 0.32;
      // a picked boat: show where it would end up under the pointer
      const selB = S.selected !== null ? (byId.get(S.selected) as THREE.Group | undefined) : undefined;
      const tgt = hoverCell && selB && S.targets.some((t) => t.r === hoverCell!.r && t.c === hoverCell!.c) ? hoverCell : null;
      if (tgt && selB) {
        const key = `${selB.userData.cls}`;
        if (!ghost || ghostKey !== key) {
          if (ghost) scene.remove(ghost);
          ghost = boat(selB.userData.cls, { ghostly: true, lights: false });
          ghost.scale.setScalar(1.25);
          scene.add(ghost);
          ghostKey = key;
        }
        const gp = at(tgt.r, tgt.c);
        ghost.visible = true;
        ghost.position.set(gp.x, 0.05 + Math.sin(time * 3) * 0.02, gp.z);
        const pts = [new THREE.Vector3(selB.position.x, 0.06, selB.position.z), new THREE.Vector3(gp.x, 0.06, gp.z)];
        ghostLine.geometry.setFromPoints(pts);
        ghostLine.computeLineDistances();
        ghostLine.visible = true;
      } else {
        if (ghost) ghost.visible = false;
        ghostLine.visible = false;
      }
      const sel = fleet.children.find((m) => m.userData?.boatId === S.selected && S.selected !== null);
      selRing.visible = !!sel;
      if (sel) {
        selRing.position.set(sel.position.x, 0.04, sel.position.z);
        selRing.scale.setScalar(1 + Math.sin(time * 4) * 0.06);
      }
      hoverMat.opacity = hoverCell && interactive() ? 0.1 : 0;
      if (hoverCell) hover.position.set(at(hoverCell.r, hoverCell.c).x, 0.035, at(hoverCell.r, hoverCell.c).z);
      targetsG.children.forEach((m, i) => {
        if (i % 2 === 0) m.scale.setScalar(1 + Math.sin(time * 3 + i) * 0.12);
      });

      // showcase
      const showOn = S.pose === 'market' || S.pose === 'fleet';
      workLamp.intensity += ((showOn ? 22 : 0) - workLamp.intensity) * Math.min(1, dt * 3);
      turntable.rotation.y = tt * 0.3;
      show.visible = showOn || workLamp.intensity > 1;
      if (showOn) dressShowcase();

      // the sweep
      const ln = S.sweepLane;
      if (ln !== null && ln !== undefined) {
        const isRow = ln < 4;
        const u = reduced ? 0.5 : (Math.sin(tt * 0.8) + 1) / 2;
        const along = ORIGIN - CELL * 0.4 + u * CELL * 3.8;
        const x = isRow ? along : ORIGIN + (ln - 4) * CELL;
        const z = isRow ? ORIGIN + ln * CELL : along;
        cutter.visible = true;
        cutter.position.set(isRow ? x : x + CELL * 0.75, 0, isRow ? z - CELL * 0.75 : z);
        cutter.rotation.y = isRow ? 0 : -Math.PI / 2;
        const col = S.stamp === 'PASS' ? C.pass : S.stamp === 'SEIZED' ? C.seized : 0xfff8ec;
        search.intensity = 26;
        search.color.set(col);
        search.position.set(cutter.position.x, 2.4, cutter.position.z);
        search.target.position.set(x, 0, z);
        cone.position.set((cutter.position.x + x) / 2, 1.2, (cutter.position.z + z) / 2);
        cone.lookAt(x, 0, z);
        cone.rotateX(Math.PI / 2);
        coneMat.uniforms.uColor.value.set(col);
        coneMat.uniforms.uAlpha.value = 0.5;
      } else {
        cutter.visible = false;
        search.intensity = 0;
        coneMat.uniforms.uAlpha.value = 0;
      }
      const since = time - pulseAt;
      const pm = pulse.material as THREE.MeshBasicMaterial;
      if (since < 2.2 && lane.visible) {
        const k = since / 2.2;
        const isRow = (S.sweepLane ?? S.highlightLane)! < 4;
        const along = ORIGIN - CELL / 2 + k * CELL * 4;
        pulse.position.x = isRow ? along : lane.position.x;
        pulse.position.z = isRow ? lane.position.z : along;
        pulse.scale.setScalar(1 + k * 2.5);
        pm.opacity = (1 - k) * 0.9;
      } else pm.opacity = 0;

      // camera: fly, then breathe and follow the pointer a little
      if (flyAt >= 0) {
        const k = Math.min(1, (time - flyAt) / flyDur);
        const e = ease(k);
        cur.pos.lerpVectors(from.pos, to.pos, e);
        // arc up a little mid-flight
        cur.pos.y += Math.sin(Math.PI * k) * Math.min(3, from.pos.distanceTo(to.pos) * 0.12);
        cur.look.lerpVectors(from.look, to.look, e);
        cur.fov = from.fov + (to.fov - from.fov) * e;
        cur.sx = from.sx + (to.sx - from.sx) * e;
        cur.sy = from.sy + (to.sy - from.sy) * e;
        if (k >= 1) flyAt = -10;
      }
      const tableView = S.pose === 'table' || S.pose === 'watch';
      // your move: the camera leans in a touch; a sweep: it leans towards the lane
      turnK += ((tableView && S.myTurn ? 1 : 0) - turnK) * Math.min(1, dt * 1.5);
      const sl = tableView ? S.sweepLane : null;
      sweepK += ((sl !== null && sl !== undefined ? 1 : 0) - sweepK) * Math.min(1, dt * 1.2);
      if (sl !== null && sl !== undefined) {
        const c = sl < 4 ? at(sl, 1.5) : at(1.5, sl - 4);
        sweepAt.set(c.x, 0, c.z);
      }
      const par = reduced ? 0 : tableView ? 0.12 : 0.45;
      camera.position.set(
        cur.pos.x + mouse.x * par + (reduced ? 0 : Math.sin(tt * 0.11) * (tableView ? 0.08 : 0.35)),
        cur.pos.y - mouse.y * par * 0.5 + (reduced ? 0 : Math.sin(tt * 0.17) * 0.06),
        cur.pos.z,
      );
      if (shake > 0.001) {
        camera.position.x += (Math.random() - 0.5) * shake * 0.35;
        camera.position.y += (Math.random() - 0.5) * shake * 0.35;
        shake *= Math.pow(0.02, dt);
      }
      tmpLook.copy(cur.look).lerp(sweepAt, sweepK * 0.22);
      camera.lookAt(tmpLook);
      const w = W();
      const h = H();
      const fw = w * (1 + 2 * Math.abs(cur.sx));
      const fh = h * (1 + 2 * Math.abs(cur.sy));
      // a taller virtual frame zooms in; widen the lens to keep the same framing
      const lensFov = cur.fov - turnK * 1.4 - sweepK * 3.2;
      camera.fov = (2 * Math.atan(Math.tan((lensFov * Math.PI) / 360) * (fh / h)) * 180) / Math.PI;
      camera.aspect = fw / fh;
      camera.setViewOffset(fw, fh, cur.sx < 0 ? 2 * Math.abs(cur.sx) * w : 0, cur.sy < 0 ? 2 * Math.abs(cur.sy) * h : 0, w, h);
      camera.updateProjectionMatrix();

      flashAmt *= Math.pow(0.05, dt);
      aberr *= Math.pow(0.08, dt);
      final.uniforms.uTime.value = time;
      final.uniforms.uFlash.value.copy(flashCol);
      final.uniforms.uFlashAmt.value = flashAmt;
      final.uniforms.uAberration.value = aberr;
      composer.render();
      raf = requestAnimationFrame(tick);
    }
    raf = requestAnimationFrame(tick);
    const onVis = () => {
      if (!document.hidden && !raf) {
        lastT = clock.getElapsedTime();
        raf = requestAnimationFrame(tick);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    const onResize = () => {
      renderer.setSize(W(), H());
      composer.setSize(W(), H());
      camera.aspect = W() / H();
      setRes();
      aim(S.pose, true);
    };
    window.addEventListener('resize', onResize);
    return () => {
      alive = false;
      cancelAnimationFrame(raf);
      unsub();
      unfx();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointermove', onDrag);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVis);
      composer.dispose();
      renderer.dispose();
      el.innerHTML = '';
    };
  }, []);

  return <div ref={host} className="world" aria-hidden="true" />;
}
