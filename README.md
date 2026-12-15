# Cold Read: Blockade

![Cold Read: Blockade. The Colonel, the Fence and the Runner at the table while the patrol's searchlight sweeps the strait](docs/cover.jpg)

**A bluffing game of hidden boats, played on Zama's FHEVM.** Every boat in the strait is encrypted on chain. Players
bid on how many hulls sit in a lane; a call sends the patrol to count every hidden hull, and the only thing anyone
learns is one word: **PASS** or **SEIZED**. Nobody, not the other players, not the server, not us, ever sees the
boats.

Built for the Zama Developer Program, Mainnet Season 5: Confidential Gaming. Everything here runs on Sepolia.

> **Disclaimer:** This project is not audited, endorsed or operated by Zama. Use at your own risk.

**[▶ Play in the browser](https://cold-read-blockade.pages.dev)** (no wallet, gas is sponsored) ·
**[Watch a finished Sepolia table](https://cold-read-blockade.pages.dev/?replay=0xe58bf18DdBff221A6C57c144a93E965823dFd398)** ·
**[▶ Pitch video (3 min)](https://youtu.be/CqcSu8HV8dU)** ·
[Contracts](#contracts-on-sepolia) · [Tables played](#tables-played-on-sepolia) · [Security](docs/security.md)

![The Fence gives a tell while he decides; your boats are lit, everything else is fog](docs/shot-table.jpg)

## The game in one minute

- The strait is a 4×4 grid in the fog. Each captain hides four boats in it: Skiffs (1 hull), a Freighter
  (2 hulls), a Ghost (0 hulls, moves through reefs) and a Runner (moves two cells). Which boat is which class is
  hidden too.
- On your turn you **bid** ("at least 5 hulls in lane B") or **call** the last bid. Lanes are the four rows and four
  columns. Every bid may carry a hidden move, and a second move per turn raises your boat's heat.
- A call sweeps the lane. The contract counts every boat of every seat in that lane under encryption and compares
  the total with the bid. Only the verdict is opened: whoever was wrong takes a strike and loses a boat to the
  patrol.
- Around that: hidden coves to find, reefs that ground boats, pings (ask a rival "how many of your boats are in lane
  C?" and only you read the answer), sealed sides (players outside a call secretly back the bid or the call),
  secret orders (private goals scored at the end), crew tables with signals and whispers, and a clock.
- When a table ends, anyone can **lift the fog**: every secret becomes publicly decryptable and the audit replays
  the whole table, recounting every sweep and checking every bot move.

## Screens

| | |
| --- | --- |
| ![Mara's first crossing: slip Dart out of column 4 before you call](docs/shot-tutorial.jpg) | ![A finished Sepolia table against two house bots in Intel TDX, replayed from chain](docs/shot-house-replay.jpg) |
| **First crossing.** Mara teaches the whole game in one guided round: bid, read a tell, move in secret, call. | **A real Sepolia table, replayed.** Two house bots attested in Intel TDX; every caster line links to its transaction. |
| ![The end of the replay: every sweep with its verdict and transaction, and Lift the fog](docs/shot-proof.jpg) | ![A quick table on a phone](docs/shot-phone.jpg) |
| **The proof.** Each sweep was counted over encrypted boats; only PASS or SEIZED was opened. Lift the fog decrypts every secret. | **On a phone.** The whole game, gas sponsored, no wallet. |

## Play

- **On Sepolia**: "Play now" makes a key in your browser; gas is paid by the game (EIP-7702 + a paymaster), so
  you need no wallet and no ETH. MetaMask works too.
  - **Against bots** (they run in your browser), **against the house** (bots in Intel TDX machines, attested on
    chain), **ranked** (the daily ladder), **for stakes** (test cUSDT), **with friends** (an invite link) or
    **quick match**.
  - **The Market** (sealed bids for cosmetics), **the ladder**, **the logbook** (voyages), **watch a table**
    (`?watch=<table>`, no wallet).
- **Offline practice**: quick table, crew table, the twelve-stop voyage and the daily strait, no chain needed.

Run it locally:

```bash
npm install
npm run dev            # http://localhost:5173
```

Gas-free play needs a Pimlico key in `.env` (`PIMLICO_API_KEY`); without one, players use their own wallet.

## What is encrypted, and what is ever opened

| Secret | Type on chain | Who can read it | Opened when |
| --- | --- | --- | --- |
| Each boat's cell, heat, flags, hull | `euint8` | Its owner | Only by the post-game audit |
| Which fleet entry each boat is (the class deal) | `euint8` | Its owner | Audit |
| Hidden moves (boat and direction) | `euint8` | Its owner | Audit (`revealMoves`) |
| Coves and reefs | `euint8` | Nobody | Audit |
| Secret orders | `euint8` | Its owner | Judged by the contract at the end; audit |
| Ping answers | `euint8` | The pinger | Never |
| Sealed sides | `euint8` | Its owner | With the verdict |
| The count in a swept lane | `euint8` | Nobody | Never; only the verdict (`ebool`) is opened |
| Boats lit by a flare (spotted) | `euint8` | Everyone | When spotted |
| Salvage balances, Market bids, stakes | `euint64` (ERC-7984) | The holder | Winning price only, at the close |

The verdict is computed under encryption (`FHE.sum` over 16 boats, `FHE.isIn` for lanes, `FHE.select` for moves,
`randEuint8` for hazards and orders), opened with `makePubliclyDecryptable`, and relayed by anyone with the KMS
signatures, which the contract checks (`checkSignatures`). `test/Confidentiality.ts` asks Zama's ACL, after every
action of a full table, who may decrypt each of these handles.

**Who deals.** A table's creator could, in the contract, preset its hazards and orders or give a seat a bonus; both
are public. The app opens every table whose seats it knows through the Lobby contract, which has no code that does
either, so those tables are fair by contract; friend-link tables are checked before joining and again before they
start. Every table screen shows the result ("Hazards & orders drawn on chain"). Details and the remaining gap:
[docs/security.md](docs/security.md#who-deals-a-table-updated-dec-10).

## Bots you can trust

Bots are labelled by the **Arena** contract:

- **Open**: says it is a bot.
- **Committed**: has published a hash of its policy.
- **Attested**: an Intel TDX quote, verified on chain by Automata's DCAP verifier, proves its key was made inside
  a genuine TDX machine and binds the policy it runs. Quotes are anchored to a recent block, so they cannot be
  replayed.
- **House**: attested, and the machine's measurements match a release we publish here.

The house bots (`apps/housebot`) run in a Phala Cloud TDX machine. Their keys never leave it, so nobody, us
included, can see their boats. The compose file carries the bot's code and a lockfile pinned by hash.
`node apps/housebot/verify.mjs` checks the whole chain of trust: the live compose file, its hash in the boot log,
the RTMR3 inside each bot's on-chain quote, and the Arena's labels.

## Ranked play, the ladder and the logbook

- **Ranked tables** are opened by the Ladder contract with one standard rule set. Only players and House bots may
  sit.
- **The ladder** (OpenSkill) is published once a day, with the whole ratings file in the calldata and its hash on
  chain. The rules live in `packages/ladder` and read only chain events, so anyone can recompute the file; the
  leaderboard has a button that does it in your browser.
- **The logbook** keeps finished voyages with their full transcript. The engine replays each run from its seed,
  checks the rules and every bot move, and ranks only runs that replay to the score they claim.

## Tables played on Sepolia

Finished tables on the current contracts, each dealt by the chain alone (no presets, no seat bonuses; the Dec 10
tables were opened by the Lobby or Ladder contract, which cannot preset). Every
bid, call, sealed side, verdict and settlement is a transaction on the table's Etherscan page.

| Date | Table | Seats | How it ended |
| --- | --- | --- | --- |
| Dec 15, 2026 | [`0xe58b…d398`](https://sepolia.etherscan.io/address/0xe58bf18DdBff221A6C57c144a93E965823dFd398) ([replay](https://cold-read-blockade.pages.dev/?replay=0xe58bf18DdBff221A6C57c144a93E965823dFd398)) | Two people in two browsers (a private Friends table) and the house Colonel, summoned into the empty seat from its Intel TDX machine | Dealt by the chain, checked by both clients before the start. 5 verdicts; Arome out, then the friend; the house Colonel wins |
| Dec 10, 2026 | [`0x9E40…7050`](https://sepolia.etherscan.io/address/0x9E40324BCcD7AF0cE6489e5612AE9a143bBb7050) | A player, the Clerk, the Fence (bots in the browser), played from the live site | Opened by the Lobby contract. 5 verdicts (3 pass, 2 seized); the player out, then the Fence; the Clerk wins |
| Dec 10, 2026 | [`0x5350…74e0`](https://sepolia.etherscan.io/address/0x53507F9Dbadc725dA8997c8e9EF6a7aDDD2374e0) | Ranked (opened by the Ladder contract): a player and the two house bots | 4 verdicts, all seized; the player out, then the Fence; the house Colonel wins. Counts toward the daily ladder |
| Dec 10, 2026 | [`0x0535…EBAd`](https://sepolia.etherscan.io/address/0x05353EA7C138EEa63beccb8755ea8c362cE5EBAd) | A player and two house bots (the Colonel, the Fence) running in an Intel TDX machine, attested on chain | Opened by the Lobby contract. 5 verdicts (2 pass, 3 seized); the player out, then the Fence; the house Colonel wins |
| Dec 10, 2026 | [`0xC9ad…b55A`](https://sepolia.etherscan.io/address/0xC9ad45E4581385F19Ad6a6be146514E619FDb55A) | A player, the Clerk, the Fence (bots in the browser) | Opened by the Lobby contract (fair by contract). 5 verdicts, all seized; the player out, then the Clerk; the Fence wins |
| Dec 9, 2026 | [`0x87C9…e739`](https://sepolia.etherscan.io/address/0x87C92F1532c5f07BF555fB7847EBe075491Fe739) | A player, the Clerk, the Fence (bots in the browser) | 5 verdicts (1 pass, 4 seized); the Fence and then the Clerk knocked out; seat 1 holds the strait |
| Dec 9, 2026 | [`0xd81e…4686`](https://sepolia.etherscan.io/address/0xd81eed90B9C014B80B292bcfe6c747c0586A4686) | A player, the Clerk, the Fence (bots in the browser) | 4 verdicts, all seized; the Fence out, then seat 1; the Clerk wins |
| Dec 9, 2026 | [`0x5873…74d5`](https://sepolia.etherscan.io/address/0x5873e17E0399871C87d5CDCF9c7Fb6c18e4374d5) | A player, the Clerk, the Fence (bots in the browser) | 4 verdicts (2 pass, 2 seized); the Fence out, then seat 1; the Clerk wins |

All of them are saved in `apps/prototype/public/replays`; the house table (`0x0535…EBAd`) plays back from the main menu (Watch, "Replay a
finished Sepolia table"), every line linked to its transaction.

## Contracts on Sepolia

| Contract | Address | Role |
| --- | --- | --- |
| TableFactory | [`0xb37D5689dE80b656106143d5bBFfD87d1826c92c`](https://sepolia.etherscan.io/address/0xb37D5689dE80b656106143d5bBFfD87d1826c92c) | Opens tables |
| BlockadeTable | [`0xfDAaba7f5b2d89A5cB5195CAB65FfC9808d3526d`](https://sepolia.etherscan.io/address/0xfDAaba7f5b2d89A5cB5195CAB65FfC9808d3526d) | Table implementation (every table is an EIP-1167 clone of it) |
| TableSetup | [`0x0e1D6fba59a190606fE96EB8268DE73CCDB63BEA`](https://sepolia.etherscan.io/address/0x0e1D6fba59a190606fE96EB8268DE73CCDB63BEA) | Module: join, start, presets |
| TableMoves | [`0x73c2416FDCEe56Fc63A67d038537762D70B18A2a`](https://sepolia.etherscan.io/address/0x73c2416FDCEe56Fc63A67d038537762D70B18A2a) | Module: hidden moves, reefs, coves, heat |
| TableExtras | [`0x69fa39e3487cB7a05668895a610917df13D27555`](https://sepolia.etherscan.io/address/0x69fa39e3487cB7a05668895a610917df13D27555) | Module: pings, signals, whispers, sides, clocks |
| TableSettle | [`0xA105C843678D091988c9BDBF6D2c45dB468CbEf7`](https://sepolia.etherscan.io/address/0xA105C843678D091988c9BDBF6D2c45dB468CbEf7) | Module: orders, settlement, post-game reveal |
| Lobby | [`0xEb4F6BC1A644fc5Fd57569d982129621C623AA18`](https://sepolia.etherscan.io/address/0xEb4F6BC1A644fc5Fd57569d982129621C623AA18) | Invites, quick match, stake tables (test cUSDT) |
| Salvage | [`0x86273Db460a489e431D174a5296cF94BC925fffd`](https://sepolia.etherscan.io/address/0x86273Db460a489e431D174a5296cF94BC925fffd) | ERC-7984 confidential token earned at tables |
| Market | [`0xfC381003c82718E9fd33EfFd8496642294dBecA2`](https://sepolia.etherscan.io/address/0xfC381003c82718E9fd33EfFd8496642294dBecA2) | Sealed-bid auctions for Salvage |
| Arena | [`0xcFD4367788FC634B34f27d8859000EA245E4232d`](https://sepolia.etherscan.io/address/0xcFD4367788FC634B34f27d8859000EA245E4232d) | Bot registry and TDX attestation (Automata DCAP) |
| Ladder | [`0x05Dec22F1E46D7e39010b2Fc75D46CeeBC38a697`](https://sepolia.etherscan.io/address/0x05Dec22F1E46D7e39010b2Fc75D46CeeBC38a697) | Ranked tables and the daily ratings |
| VoyageBook | [`0x7D589FE5226562d0c72D658A5B3EaD1d580a6Ed8`](https://sepolia.etherscan.io/address/0x7D589FE5226562d0c72D658A5B3EaD1d580a6Ed8) | Voyage records with full transcripts |

The stake token is Zama's test cUSDT (`0x4E7B06D78965594eB5EF5414c357ca21E1554491`); attestation uses Automata DCAP v1.0
(`0x95175096a9B74165BE0ac84260cc14Fc1c0EF5FF`). Every contract is verified on Etherscan (`npx hardhat run scripts/verify-all.ts --network sepolia`). All addresses:
`packages/contracts/deployments/sepolia.json`.

## Engineering

- **Tells, tuned by simulation.** Each rival's tell pattern is checked in `tools/sim/rivals.ts`: reading a rival the
  way his file teaches catches a lie 62-75% of the time; reading the backwards Runner the classic way catches 11%
  and halves your win rate. Numbers in `docs/sim-rivals.txt`.
- **Differential testing.** The rules live in a TypeScript engine (`packages/engine`). Bot tables recorded on the
  engine are replayed on the contracts action by action, and must match, in the mock and on Sepolia.
- **Tests.** 57 contract tests (traces, edge cases, bots, economy, Arena, Ladder, VoyageBook, confidentiality,
  adversarial fuzzing, and that Lobby and Ladder tables cannot be preset) and 44 engine tests (rules, chain view, 400 random tables in CI, voyage replay, adaptive reads, fairness). CI runs
  them, the cost budgets and both builds (`.github/workflows/ci.yml`).
- **Costs and speed**: [`docs/benchmarks.md`](docs/benchmarks.md). The heaviest action uses 55% of Sepolia's gas
  cap; a verdict takes about 17 seconds end to end.
- **Security review**: [`docs/security.md`](docs/security.md): Slither triage, five issues found by fuzzing and
  review, all fixed.
- **Every decision and its reason**: [`docs/decisions.md`](docs/decisions.md); every spike and run on Sepolia:
  [`docs/spikes.md`](docs/spikes.md).

## Layout

| Path | What it is |
| --- | --- |
| `packages/engine` | The rules: tables, fleets, heat, coves, reefs, pings, sides, orders, crew, bots, voyage, replay, audit |
| `packages/contracts` | The table and its modules, factory, Lobby, Salvage, Market, Arena, Ladder, VoyageBook, tests, deploy scripts |
| `packages/ladder` | The published ladder rules |
| `apps/prototype` | The game in the browser (React, Three.js, viem, Zama SDK) |
| `apps/housebot` | House bots for Phala Cloud TDX machines: runner, release, verifier |
| `tools/` | Trace maker, balance simulation, ladder rater, RPC forwarder, Phala spikes |
| `docs/` | Benchmarks, security review, decisions, spikes, screenshots |

## Commands

```bash
npm test                                  # engine and contract tests
npm run test:budget                       # cost budgets
npm run test:fuzz -w @blockade/contracts  # long adversarial fuzz (40 tables)
npm run traces                            # regenerate the engine traces
npm run sim                               # balance simulation
npm run build                             # static build of the game
npx tsx tools/ladder/rate.mts --check     # recompute the latest published ladder
node apps/housebot/verify.mjs             # check the house bots' chain of trust
```

## Limits we know about

- A bot run from someone's browser looks like a player to the chain; ranked tables offer no browser bots, and the
  ladder lists every game for the audit.
- The house machine's base image is pinned by tag, not digest.
- Attestation uses Automata DCAP v1.0, whose Sepolia collateral covers Phala's machines; v1.1's does not yet.
- `presetSecrets` and seat mods still exist in the deployed table for the Strait and tests. Tables the app opens
  go through the Lobby, which never uses them; friend-link tables are checked by the client (above). Salvage can be farmed with one's own accounts; it only buys cosmetics.
- Voyage seeds are public, so a voyage can be rehearsed before it is recorded.

## Who built it

Abraham Arome Onoja ([@arome3](https://github.com/arome3)), CTO of NatQuest, Abuja.

## Art credits

Character portraits, boat-card art, the horizon painting and the brass UI kit were generated with Kling AI (Gemini 3 Pro Image). The 3D boat models were generated from that art with Tripo AI. The rivals' calm and nervous tell clips were animated from the portraits with Kling AI (Kling 2.5) and loop by playing forward then back. The cover image was made with Nano Banana in Gemini from the game's own portraits and boat art.

The table sounds (chips on the bid, the foghorn on a call, the bell for a clean sweep, the klaxon for a seizure, flares, sonar pings, heartbeats on a nervous tell and the night sea under every table) were made with ElevenLabs Sound Effects, and the menu theme with ElevenLabs Music; all of them live in `apps/prototype/public/sfx`. Mara's voice in the first crossing and the in-game tips is ElevenLabs text to speech (`apps/prototype/public/voice`). The menu clicks are still synthesised in the browser, and every recorded cue falls back to a synthesised one until it has loaded.
