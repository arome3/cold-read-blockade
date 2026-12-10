// Drawn art for the HUD: rival portraits (a lit bust with a hat that says who they are), boat silhouettes for the
// fleet cards, and brass corner ornaments. All SVG, so it stays sharp and weighs nothing.

const HATS: Record<string, string> = {
  // a hood that falls to the shoulders
  runner: 'M30 46c0-20 10-32 20-32s20 12 20 32v14c-4-6-8-10-20-10s-16 4-20 10z',
  // a flat cap
  fence: 'M29 36c2-10 11-15 21-15s19 5 21 15c4 1 7 3 7 5-14-3-38-3-52 0 0-2 2-4 3-5z',
  // a peaked officer's cap with a badge
  colonel: 'M28 33c3-9 12-14 22-14s19 5 22 14l-2 5H30zM27 38h46l4 4c-12 3-42 3-54 0z',
  // a bowler for the clerk
  clerk: 'M33 34c0-11 8-17 17-17s17 6 17 17zM26 34h48c0 3-4 4-24 4s-24-1-24-4z',
  // a knotted bandana for crew
  captain: 'M31 37c1-11 9-17 19-17s18 6 19 17c-12-2-26-2-38 0zM68 32l9 4-8 3z',
};

const PAINTED = new Set(['runner', 'fence', 'colonel', 'clerk', 'captain']);
/** Rivals with filmed tell loops in public/art/tells. */
const FILMED = new Set(['runner', 'fence', 'colonel', 'clerk']);

export function Portrait({ who, hue = '#d4b26a', size = 72 }: { who?: string; hue?: string; size?: number }) {
  if (who && PAINTED.has(who))
    return <img className="portrait painted" src={`${import.meta.env.BASE_URL}art/portrait-${who}.jpg`} width={size} height={size} alt="" style={{ ['--hue' as any]: hue }} />;
  const id = `pt-${who ?? 'x'}`;
  const hat = HATS[who ?? ''] ?? HATS.captain;
  return (
    <svg className="portrait" viewBox="0 0 100 100" width={size} height={size} aria-hidden>
      <defs>
        <radialGradient id={`${id}-bg`} cx="50%" cy="30%" r="80%">
          <stop offset="0" stopColor={hue} stopOpacity="0.32" />
          <stop offset="1" stopColor="#05070b" stopOpacity="1" />
        </radialGradient>
        <linearGradient id={`${id}-body`} x1="0" x2="1">
          <stop offset="0" stopColor="#0d0f13" />
          <stop offset="0.75" stopColor="#1c1f26" />
          <stop offset="1" stopColor={hue} stopOpacity="0.55" />
        </linearGradient>
      </defs>
      <rect width="100" height="100" fill={`url(#${id}-bg)`} />
      {/* shoulders and neck */}
      <path d="M14 100c2-20 16-30 36-30s34 10 36 30z" fill={`url(#${id}-body)`} />
      <path d="M43 62h14v10c-4 3-10 3-14 0z" fill="#16181d" />
      {/* the head, lit from the right */}
      <ellipse cx="50" cy="46" rx="15" ry="18" fill={`url(#${id}-body)`} />
      {/* eyes catch the light */}
      <path d="M43 46h5M53 46h5" stroke={hue} strokeOpacity="0.7" strokeWidth="1.4" strokeLinecap="round" />
      <path d={hat} fill="#0a0b0e" stroke={hue} strokeOpacity="0.45" strokeWidth="0.8" />
      {who === 'colonel' && <path d="M47 26l3-3 3 3-3 3z" fill={hue} />}
      <rect width="100" height="100" fill="none" stroke={hue} strokeOpacity="0.25" />
    </svg>
  );
}

const HULLS: Record<string, JSX.Element> = {
  skiff: (
    <>
      <path d="M8 34h64l-8 10H18z" />
      <path d="M30 34v-8h14v8" />
      <path d="M38 26V12l12 12" fill="none" />
    </>
  ),
  freighter: (
    <>
      <path d="M4 34h72l-7 11H12z" />
      <rect x="14" y="24" width="10" height="10" />
      <rect x="25" y="24" width="10" height="10" />
      <rect x="36" y="24" width="10" height="10" />
      <rect x="25" y="16" width="10" height="8" />
      <path d="M54 34V18h12v16" />
      <path d="M58 18v-6" fill="none" />
    </>
  ),
  ghost: (
    <>
      <path d="M10 34h60l-8 10H18z" strokeDasharray="3 3" />
      <path d="M30 34v-9h16v9" strokeDasharray="3 3" />
    </>
  ),
  runner: (
    <>
      <path d="M4 36l14-8h40l18 8-10 8H14z" />
      <path d="M26 28l6-6h16l6 6" />
      <path d="M0 40h6M2 44h8" fill="none" />
    </>
  ),
};

export function BoatArt({ cls, size = 80 }: { cls: string; size?: number }) {
  return (
    <svg className={`boat-art ${cls}`} viewBox="0 0 80 50" width={size} height={(size * 50) / 80} aria-hidden>
      <path d="M0 47c8-3 14 3 22 0s14-3 22 0 14 3 22 0 10-2 14 0" fill="none" stroke="currentColor" strokeOpacity="0.3" />
      <g fill="currentColor" fillOpacity={cls === 'ghost' ? 0.08 : 0.16} stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round">
        {HULLS[cls] ?? HULLS.skiff}
      </g>
    </svg>
  );
}

const ART = (p: string) => `${import.meta.env.BASE_URL}art/${p}`;

/** Painted boat art for the fleet cards. */
export function CardArt({ cls }: { cls: string }) {
  return <img className={`card-art ${cls}`} src={ART(`card-${cls}.jpg`)} alt="" draggable={false} />;
}

/** Four cast-brass corner pieces around any positioned box. */
export function Corners() {
  return (
    <>
      {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
        <img key={c} className={`corner ${c}`} src={ART(`ui/corner-${c}.png`)} alt="" draggable={false} />
      ))}
    </>
  );
}

/**
 * The read: while a rival decides, the camera cuts to a close-up of them. It starts soft and comes into focus; a
 * nervous tell plays on the face as a tremor, a glance and an amber heartbeat on the rim light, a calm one as a slow
 * breath under a cool light. The tell's words sit underneath.
 */
export function CloseUp({ who, name, tell, shown, nervous }: { who: string; name: string; tell?: string | null; shown: boolean; nervous: boolean }) {
  const src = PAINTED.has(who) ? ART(`portrait-${who}-tall.jpg`) : ART('portrait-captain-tall.jpg');
  const mood = shown && tell ? (nervous ? 'nervous' : 'calm') : 'reading';
  // filmed tells (Kling): a calm and a nervous loop per rival; the painting stays underneath as the fallback
  const filmed = FILMED.has(who);
  const clip = mood === 'nervous' ? 'nervous' : 'calm';
  return (
    <div className={`closeup ${mood} ${filmed ? 'filmed' : ''}`} aria-live="polite">
      <div className="cu-frame">
        <img className="cu-img" src={src} alt="" draggable={false} />
        {filmed &&
          (['calm', 'nervous'] as const).map((c) => (
            <video key={c} className={`cu-vid ${c === clip ? 'on' : ''}`} src={ART(`tells/${who}-${c}.mp4`)} muted loop playsInline autoPlay preload="auto" onError={(e) => ((e.target as HTMLVideoElement).style.display = 'none')} />
          ))}
        <i className="cu-lamp" />
        <i className="cu-rim" />
        <i className="cu-vig" />
        <i className="cu-scan" />
        <span className="cu-rec">● Reading</span>
      </div>
      <span className="cu-name">{name}</span>
      <p className="cu-tell">{shown && tell ? tell : <span className="cu-dots">watching<b>.</b><b>.</b><b>.</b></span>}</p>
    </div>
  );
}

/** Warm the cache with a table's tell clips so the first close-up starts at once. */
export function preloadTells(who: string[]) {
  for (const w of new Set(who)) if (FILMED.has(w)) for (const c of ['calm', 'nervous', 'win', 'lose']) fetch(ART(`tells/${w}-${c}.mp4`)).catch(() => {});
}

/** The verdict lands on a face: a rival who won the sweep smirks, one who lost winces. Plays once. */
export function Reaction({ who, name, won }: { who: string; name: string; won: boolean }) {
  const src = PAINTED.has(who) ? ART(`portrait-${who}-tall.jpg`) : ART('portrait-captain-tall.jpg');
  return (
    <div className={`closeup reaction ${won ? 'won' : 'lost'}`}>
      <div className="cu-frame">
        <img className="cu-img" src={src} alt="" draggable={false} />
        {FILMED.has(who) && <video className="cu-vid on" src={ART(`tells/${who}-${won ? 'win' : 'lose'}.mp4`)} muted playsInline autoPlay preload="auto" onError={(e) => ((e.target as HTMLVideoElement).style.display = 'none')} />}
        <i className="cu-rim" />
        <i className="cu-vig" />
      </div>
      <span className="cu-name">{name}</span>
      <p className="cu-tell">{won ? 'Takes the sweep.' : 'Loses a boat.'}</p>
    </div>
  );
}
