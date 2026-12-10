# Design notes: the luxury sci-fi remake

The interface was rebuilt from scratch in December 2026. These are the choices and where they came from.

## Direction

Sleek luxury sci-fi: a near-black field, warm ivory type, one brass accent, and a moonlit 3D strait as the stage.
Three references shaped it:

- **Destiny 2 menus.** Colour is a signal, not decoration. Brass marks what you can act on or what is yours (your
  turn, your seat, the selected mode, the winning row); everything else is ivory or grey. Hierarchy comes from
  size and weight, with mono micro-labels above every value.
- **Returnal's HUD.** Gameplay first: the strait takes the largest part of every table screen, and the status
  lives in one glass bar (wallet, gas, table, phase, status) instead of scattered sentences.
- **visionOS glass.** Panels are layered, slightly translucent, with a hairline sheen on the top edge and soft
  depth shadows. Hover lifts a card and a brass glow follows the pointer.

Motion is restrained: text rises in on load, the verdict stamp opens its letter spacing, live elements pulse.
Everything respects `prefers-reduced-motion`.

## System

- **Type:** Space Grotesk (light, for display and numbers), Inter (body), JetBrains Mono (labels, addresses).
  All self-hosted with `@fontsource`; no third-party font requests.
- **Colour tokens:** `--bg-0 #040507`, `--ink #f2efe8`, `--brass #d4b26a` / `--brass-2 #ecd59b`. Three signal
  colours only where the game needs them: pass `#8fe3b4`, seized `#ff5a5f`, heat `#ffa34d`.
- **Components:** `.page-head` (eyebrow, display title, lead), `.hud` (status bar), `.panel`, `.card` / `.mode`
  (selectable cards), `.stat`, `table.board` (ladder and logbook), `.lot` (market lots with paint swatches),
  `.seat` (seat cards with trust labels), `.btn` variants (gold for the one main action per screen).

## The 3D strait

Three.js with a shader sea (Gerstner waves, fresnel, a moon path, crest foam), a gradient sky dome and stars,
ACES tone mapping and a light bloom pass. The chart is drawn as hairlines with brass corner ticks; your boats are
lit hulls with running lights, rivals stay in the fog until a flare spots them. On a call the patrol cutter
sweeps the lane with a spotlight and the verdict stamps over the scene.

The home and the wallet screen use a wide cinematic camera (`variant="hero"`); tables use a closer camera with a
warm key light so hulls read, and a dimmer moon path so the grid stays legible. Rendering pauses when the canvas
is off screen or the tab is hidden.

## Screens

Home (hero, on-chain and practice cards, fleet editor) · wallet gate · mission select (six table modes with a
briefing and the sealed fleet) · lobby (seat pips, invite link) · on-chain table (HUD, strait, chart, seats,
command panel, results) · practice table · voyage · ladder · logbook · market · spectator · rules.
Each was checked at 1440 px and on a 390 px phone.

## Version 3: from website to game (Dec 2026)

Review verdict: v2 read as a styled website. v3 follows the research in the game UI plan:

- **One persistent world** (`World.tsx`): a single full-screen Three.js scene that never unloads. Every screen is a
  camera pose (title, menu, practice, table, market showcase, lighthouse for the ladder…) and changing screens flies
  the camera. A final pass adds grain, a cool/warm grade, a vignette and the verdict's colour split and flash.
  Quality steps down by itself on slow devices (pixel ratio, then bloom).
- **Title and main menu** built to the Kling style frame in `docs/style-frames/`: the gold logotype, a numbered
  menu with brass brackets, hover-to-preview camera moves, a live block ticker.
- **The table is a game board**: the 3D chart fills the screen and is the only chart; boats and moves are picked in
  3D. The HUD sits on the edges: a hanging bid plate, rival portrait cards with cipher tags, heat and strikes, a
  case-file drawer, your fleet as cards, a hull and lane dial, and BID / CALL LIAR orbs. Same layout for practice,
  Sepolia and spectating.
- **The verdict**: the HUD dims, the cutter sweeps, the patrol's count scrambles as cipher text, then PASS or
  SEIZED slams in with a shock wave, shake, flash and a bass hit.
- **Type and shape**: Chakra Petch for display and numbers, clipped corners and brass corner ornaments, no pills.
- **Sound**: a mixed kit through a master compressor and a generated room: wooden bid thud, horn for a call, bells
  for a pass, a low horn and hit for a seizure, UI ticks, and a sea ambience.

## Version 3.1: teaching and reading (Dec 2026)

A review as a game, not a demo, found two weak spots: a newcomer didn't know what a good move was, and the waits
(bots thinking, encrypted transactions) felt like loading. The title is *Cold Read*, so the fix for both is the same:
give the player people to read.

- **First crossing** (`Practice › First crossing`, offered on the menu until played): Mara walks you through one
  scripted round on a fixed table: your lit boats, the fog, an opening bid you can prove ("3 in B": Marlin plus
  the freighter Heron), an honest raise, a lie with a nervous tell, a secret move, a call, SEIZED. Then the table
  plays on as a normal game. The table is laid out so the lie stays a lie whatever you move (checked against all
  4,160 move combinations), and the audit marks the two scripted bot moves as lesson moves.
- **Tells**: while a rival decides, their cipher tags tick and, part-way through, they give a tell. Each rival has
  their own pattern, to be learned rather than read off a colour: the Clerk is nervous on 90% of lies and 8% of
  honest bids, the Fence 82/16, the Captain 80/20, the Colonel a near coin flip (55/45), and the Runner backwards
  (nervous 75% of the time when honest, 20% when lying). The 82/16 baseline came from `tools/sim/tells.ts` (at
  70/25 reading tells did not pay). Tells carry no colour code anywhere: the words, the filmed face and the case file are all the player gets. Each
  rival's record is kept across tables in a rival file on their card ("nervous → lie 4/5"), and after eight tells
  the file states the pattern. `tools/sim/rivals.ts` (800 tables a rival, results in `docs/sim-rivals.txt`): a
  call on the tell the file teaches catches a lie 75% of the time against the Clerk, 74% against the Fence and 62%
  against the Runner read backwards. Reading the Runner the classic way catches 11% and halves your win rate
  (16.9% to 8.6%); trusting the Colonel's tells costs you too (21.4% to 16.5%). Reading right moves the win rate
  only a point or two, because these bots seldom leave a lie uncalled; reading wrong costs a lot. The case file logs
  them, and the end of the table scores them against the truth ("Nervous 3, 2 were lies"), so a player learns that
  reading people works, and who bluffs how.
- **Just-in-time lessons**: the first time you must give up a boat, run a boat hot, see a flare, see a tell or have
  a ping, Mara explains it once.
- **The Sepolia wait as a pipeline**: your move shows its real stages and timings (sealed in your browser with a proof
  from Zama's relayer, sent, mined in block N) and what the table will and won't learn. Rivals deciding on chain
  show a live timer and ticking tags.
- **Filmed tells**: each rival has a calm and a nervous clip (Kling 2.5 image-to-video from the portrait, 5 s, played
  forward then back so it loops; about 130 KB each in `public/art/tells`). The close-up plays the calm clip out of
  focus while the rival thinks, then the clip that matches the tell. The painting and the CSS animation stay
  underneath as the fallback.
- **Bosses read you**: within a table, reading bosses track the human's public record (calls vs bids, swept bids
  that were lies, a favourite lane) and adapt: they call a liar sooner, believe an honest one, bluff bigger at a
  player who never calls, and assume hulls in a lane you keep bidding. Only public events feed it, so the audit
  replays it. A read needs evidence: three swept bids for liar or honest, six turns for timid or trigger-happy,
  and three bids in one lane. Reading bosses also never call a bid that a verdict has just proved. The table tells
  you ("They have your number"), and the results list what they learned. Quick tables play to three strikes.
- **Verdict reactions**: the loser's and winner's close-ups play a wince or a smirk (Kling clips) as the stamp lands.
- **Sepolia safety net**: if Zama's relayer turns down a move, the table says so plainly and offers the replay; a finished
  Sepolia table against two attested house bots (Dec 10, opened by the Lobby contract, so dealt by the chain by contract) can be replayed from its saved on-chain log, every line linked to
  its transaction.
