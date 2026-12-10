# Security review (step 10, Nov 19, 2026)

What was checked, what was found and fixed, and what is accepted. Tests named here run in CI
(`.github/workflows/ci.yml`).

## How

- **Static analysis**: Slither 0.11 over every contract (118 medium/high results before triage, all triaged
  below).
- **Confidentiality** (`test/Confidentiality.ts`): after every action of a full table, the Zama ACL is asked, for
  every encrypted handle (each boat's cell, state and hull, starting cells, classes, orders, finds, ping answers,
  sides, hazards, logged moves), who may decrypt it. Only the owning seat may; never another seat, the table's
  creator or an outsider; nothing is publicly decryptable except what the rules open (the verdict, flares, sealed
  sides at the verdict, a seat's finds when it settles) until the post-game audit, which cannot run earlier.
- **Adversarial fuzzing** (`test/Fuzz.ts`): while bots play real tables, outsiders and out-of-turn seats send
  forbidden calls with valid encrypted inputs (bids, calls, moves, pings, sides, joins, restarts, re-initialising,
  forged verdicts and settlements with bad KMS signatures, early audits, early voids, early settles, bids in lanes
  that do not exist, zero bids, pinging oneself). Each must revert and leave a digest of the table unchanged.
  20 tables, 2,130 calls: all refused. `npm run test:fuzz` runs 40 tables.
- **Rules fuzzing** (`packages/engine/test/fuzz.test.ts`): random seats, fleets, traits, modifiers, policies and
  settings; invariants after every action; random illegal actions must throw without touching the table; every
  table must finish and pass the audit. 3,000 tables locally, 400 in CI.
- **Cost budgets** (`test/Budget.ts`): every recorded table replayed; the worst gas, HCU and HCU depth of each
  action must stay under 90% of Sepolia's caps and within 10% of `test/fixtures/budgets.json`.

## Found and fixed

1. **A table could never end.** Settings with no seizures and no round limit (`seizeOnLoss = false`,
   `maxRounds = 0`) make a table where nobody loses boats or strikes. Found by the rules fuzzer. Both the engine
   and `initialize` now refuse them.
2. **House labels could outlive the code they vouched for.** Quotes carried only (address, policy). The seat
   keys come from the app id, which survives a compose update, so an operator could ship different code under
   the same app and replay an old quote to keep the House label. Quotes must now be bound to a block from the
   last 256 (`keccak(sender, policy, blockhash(anchor)), anchor`), and the Arena refuses older anchors
   (`StaleQuote`).
3. **Stakes could be stranded in the Lobby.** An open ante table took stakes from more players than it had seats
   (late stakers could never sit, and lost the ante to the winners), and a table that never started held every
   stake forever. A stake past the last seat now goes straight back, and `cancel` returns every stake once a
   table has failed to start for 7,200 blocks.
4. **The table implementation could be initialised by anyone.** Harmless (it is not a registered table), but the
   implementation now locks itself in its constructor.
5. **A bot asked the same ping twice in one turn**, so the post-game audit could not reproduce its moves. Found by
   the rules fuzzer; the policy now asks each question once.

## Slither results, triaged

- `uninitialized-state` (36, high): false positives. The table modules share `TableStorage` and run by
  `delegatecall`; the state is written by other modules.
- `controlled-delegatecall` (1, high): the router delegates only to the four module addresses fixed as
  immutables at deploy, chosen by selector; callers cannot choose the target.
- `reentrancy-no-eth` (9): the external calls are to the FHEVM executor and ACL, the table factory, and our own
  ERC-7984 token (no receiver hooks on these transfers). State is not read back across them in a way that could be
  exploited; the fuzzer covers repeated and out-of-order calls.
- `unused-return` (39), `uninitialized-local` (20): FHE library calls whose results are stored through other
  paths, and zero-initialised loop locals.

## Who deals a table (updated Dec 10)

The factory is open to anyone. The table contract lets its creator do two things no seat can: hand over the
hidden coves, reefs and orders (`presetSecrets`, kept for the Strait checkpoints and tests) while the table is
still open, and give a seat a bonus (`Mods`) when it is created. Both leave public marks: `presetDone` and each
seat's `mods`.

**Enforced by contract.** The Lobby and the Ladder open tables through the factory with empty mods and have no
code that calls `presetSecrets`, so a table they create is dealt by `FHE.randEuint8` and nothing else. The app
opens every table whose seats it knows through the Lobby (`openInvite`, reserved for exactly those players):
tables against browser bots, against the house (the Arena's attested roster), quick matches, stake tables, and
ranked tables (the Ladder). The badge then reads "drawn on chain · by contract".

**Checked by the client.** A table left open for friends from a link is created by the player who shares it. For
those, `fairness()` (`apps/prototype/src/chain/game.ts`, logic in `packages/engine/src/fairness.ts`, tested in
`packages/engine/test/fairness.test.ts`) requires the address to be a factory table, `presetDone` false and no
mods. It runs before joining, again right before the app or a house bot sends `start` (after which presetting
is impossible), and the badge re-reads it on every phase change. While such a table is still open the badge says
"Fair so far · checked again at the start".

**The gap that remains.** On a player-made table, the creator could preset in the same block as the last join and
start it themselves before anyone re-checks. The badge then turns to a warning as soon as the table starts and
the house bots never start such a table, but the game has begun. Closing that inside the contract (refusing
`presetSecrets` once anyone has joined) needs a new table implementation, factory, Lobby, Ladder, Arena and
Salvage; with the deadline close we chose to route tables through the Lobby instead, which removes the gap for
every table except friend links.

## Accepted, and why

- **The voyage logbook is honest about rules, not about effort.** Each run's seed is public, so a player can
  rehearse a day's voyage offline before recording it. The engine replays every run and ranks only runs whose
  rules and bot moves check out; the logbook is a daily puzzle board, not a prize table.

- **Salvage can be farmed** by opening tables against one's own accounts (`claimTable` pays any finished table). Salvage buys cosmetics at the Market;
  the ladder only counts ranked tables, whose standard rules and seat rules are fixed by the Ladder contract.
- **A bot run from a browser looks like a player to the chain.** Ranked tables cannot tell; the client offers no
  bots there, and the ladder file lists every table so suspicious play can be checked with the audit.
- **The ladder trusts its rater to publish**, but not to be right: the rules are public, the file is in the
  calldata, and anyone can recompute it from the chain (the leaderboard has a button for it).
- **The house machine's image is pinned by tag** (`node:22.12.0-alpine3.21`), not digest; the registry could not
  be reached from the build environment. The bot's own code and every npm package are pinned by hash.
- **One player can stall a table** until its clock runs out (`timeout`) or the verdict window passes
  (`voidRound`); both are bounded by the table's settings.
