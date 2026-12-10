# Decisions made during week one

Each change below was forced by the simulation or by an edge case the tests found. The spec should be updated to match.

## Rule changes

1. **Heat is per action, not per round.** Each bid or call may carry one free move; a second move in the same action adds one heat to that boat. On chain every action sends a move (a stay looks the same), so "first move in a round" could not be enforced without leaking whether a boat really moved.
2. **Knocked out of a table: one boat is seized, the rest sail home.** Before, every boat of a knocked-out player counted as seized, which ended 96% of voyages in act I.
3. **The opening minimum drops when too few hulls remain** to ever meet it (late tables with two boats each).
4. **A crew partner may call their partner's bid when no legal raise is left.** Otherwise the table could lock.
5. **The refit reward is a free refit at the next market.**

## Voyage economy (tuned by simulation)

| Setting | First spec | Now |
| --- | --- | --- |
| Boats lost for the run | Every boat seized at any table | Only the boat seized when you are knocked out |
| Crates for winning a patrol table | 0 | 1 |
| Crates for beating a boss | 2 | 2 |
| Endings | 5+ / 2–4 / 1 | 10+ / 6–9 / 5 or fewer |

With a bot in the player's seat winning about 40% of tables, 18% of voyages are cleared under the new economy
against 4% before. A good human should do better; tune again after playtests.

## Findings to check with people

- **The third seat is often a bystander.** In bot play the seat two places after the opener took about 10% of turns, because most rounds end after one or two bids.
- **The opener loses most sweeps** (about 57%), because bots open close to the odds and the next seat calls. Table wins are still even by seat (32 / 30 / 39%), so it does not decide matches.
- **Heat is barely used by bots** (0.3 second moves per table; no boat reached three heat). Whether people use it is a playtest question; a heat limit of 2 is the first thing to try.
- **Ghost fleets win less** (29% against an even 33%; Freighter fleets 38%). The Ghost may need a perk.
- **Movement breaks the lock bid.** With movement off, a repeated bid that passed was still true 52% of the time when called; with movement on, 27%.

Full numbers: `docs/sim-results.txt`.

## Step 3: the core table contract (Nov 18, 2026)

6. **Players deal their own classes in secret, instead of a random shuffle.** On chain each player places their
   boats, so they also choose which boat is the Freighter, the Ghost and the Runner, sent as an encrypted
   permutation. Rivals see only the public make-up of the fleet, as before. This costs less than a random deal
   (a hull is `1 + [Freighter] - [Ghost]`, three operations a boat), gives the player a real choice, and an
   assignment that is not a permutation falls back to the listed order with a private error code.
7. **The boat seized on a knockout is named at the reveal.** The engine takes the cheapest class first, but
   classes are hidden during play, so the contract records that one boat is owed and names it when the table's
   secrets are revealed at the end.
8. **A Runner's second step is part of every move.** Each move carries two directions; the second counts only if
   the chosen boat is the Runner, so a move does not reveal whether a Runner moved.

**Costs at this step** (mock, 40 bot tables): a hidden move 3.8M HCU (19%), a call at a four-seat table 5.8M
(29%), with depth 1.26M (25% of Sepolia's 5M). Depth now grows with every step a move takes, so it is checked as
closely as total HCU.

## Step 4: the whole table on chain (Nov 18, 2026)

9. **Every transaction must fit Ethereum's 16,777,216 gas cap (EIP-7825, live on Sepolia).** At about 55k gas
   per encrypted operation this binds before Zama's HCU limits do. Three changes follow:
   - **Each boat is two encrypted bytes**: its cell (row * 4 + column) and its state (flags in bits 0..5, heat in
     bits 6..7). Half the write-backs and permission grants of four separate values.
   - **The count is its own transaction, `sweep`.** Anyone may send it (the caller's client does), and it runs
     while the side window is open, so players do not wait longer.
   - **A second move is its own transaction, `moveFirst`,** sent before the bid or call that carries the second
     move. It settles a boat owed first, so the order matches the engine exactly.
   Heaviest actions now: a call carrying a second move 55% of the gas cap, a sweep at a four-seat table 50%,
   joining 49%. Depth peaks at 33% of Sepolia's 5M, HCU at 28% of 20M.
10. **The table is split into modules** to stay under the 24 KB contract limit: `BlockadeTable` (entry: bid,
    call, sweep, verdict) and `TableSetup`, `TableMoves`, `TableExtras`, `TableSettle`, which run in the table's
    context by delegatecall over one shared storage layout. `TableMoves` is never routed from outside.
11. **The heat limit is 2 or 3** (the spec allowed 4): heat lives in two bits of a boat's state.
12. **Sides open with the verdict.** A call moves the table to the sides phase; the verdict, spotted boats and
    sides are made decryptable together only once the count is made and every side is sealed (or the window has
    closed). Nobody can read the verdict before choosing a side.
13. **Order of a second move's heat:** the Fence's free move is checked first (it is public), then the Ghost, then
    a quiet boat's first heat. The engine follows the same order.
14. **Coves, reefs and orders can be handed over by the table's creator** (`presetSecrets`), which the Strait
    needs for its season caches and the tests use to match the engine. Otherwise they are drawn by encrypted
    randomness at the start.
15. **Spotted boats are published as cell + 1** (0 = not spotted), only for seats that made a second move since
    the last call, so ordinary calls pay nothing for spotting.

## Step 5: playing on Sepolia (Nov 18, 2026)

16. **Tables are clones from a `TableFactory`**; whoever asks the factory becomes the table's creator, so a
    lobby or the Strait can preset its secrets.
17. **Bots decide from a seat's view rebuilt from chain data** (`tableFromChain` in the engine): public state and
    logs, plus only that seat's own decrypted boats and ping answers. The same policies run in the simulation,
    the contract tests (`test/Bots.ts`), Node bot seats (`scripts/lib/botseat.ts`) and the browser.
18. **Practice on chain runs its bots in the player's browser**, each with its own local key funded by the player.
    The player could read those keys, so these tables are practice, never ranked; house bots in an enclave come
    with the arena.
19. **Reads after writes are pinned to the newest block seen** (`tools/rpc/forward.mjs`), and transactions are
    simulated without a gas price, because public RPCs balance load across lagging nodes and simulate calls with a
    10-billion gas default.
20. **Sepolia gas price 0.0002 gwei.** The base fee is a few wei; a full table costs about 0.0001 test ETH.

## Step 6: playing without a wallet or ETH (Nov 18, 2026)

21. **EIP-7702 plus Pimlico's paymaster replaces session keys and passkey smart accounts.** Each player gets an
    ordinary key kept in their browser; EIP-7702 gives that address smart-account code so Pimlico can pay its
    gas, while it still signs like a plain wallet, which Zama's user decryption requires (a smart account's
    ERC-1271 signature would not do). The table sees the player's own address as the sender, so permissions and
    decryption work unchanged. Bots run the same way, so nobody needs ETH. Spike: `tools/spikes/aa7702.mjs`.
22. **Sponsored calls are prepared by the bundler, then sent with 30% more call gas**, because an empty account
    fails an ordinary gas estimate and encrypted work can exceed a tight one.
23. **The Pimlico key is built into the page.** Before publishing, restrict it in the Pimlico dashboard to the
    site's origin and a Sepolia sponsorship policy with a spending cap.
24. **Salvage is an ERC-7984 token (OpenZeppelin's, built on FHEVM 0.13).** A seat claims what it earned at a
    finished, settled table once (`claimTable`); negative totals pay nothing.
25. **The Market sells by sealed bid.** Each bid moves encrypted salvage into escrow; only the winner and the price
    are opened at the close. A bid above the bidder's balance moves nothing and so can never win. Losing bids are
    refunded still encrypted.
26. **The Lobby runs invites, quick match and ante tables.** It opens its tables through the factory, so it can
    reserve their seats (`allowPlayers`). An ante is taken with `confidentialTransferFrom`; whether the full
    ante moved is opened before the seat is reserved, and the pot is paid 95 blocks after the table ends.
27. **Friends play from a link** (`?table=0x…`): anyone with it can take an open seat; the host's browser runs any
    bots at the table, so the host keeps the tab open. The last player to sit starts the table.

## Step 8: the Arena and attested house bots (Nov 18, 2026)

28. **Every bot carries a trust label from the Arena contract**: Open (says it is a bot), Committed (published a
    policy hash), Attested (an Intel TDX quote, verified on chain, binds its key and policy hash), House
    (attested, from a machine whose measurements match a release we list). Attested labels expire after 7 days,
    so a bot must keep proving it still runs in a live machine. The client shows the label next to each seat.
29. **House bots run in Phala Cloud TDX machines (dstack).** Each seat key is derived inside the machine by its
    key service, so nobody, us included, holds it or can read the bot's boats. The bot registers itself: it asks
    the machine for a quote whose report data is (its address, its policy hash) and sends it to the Arena.
30. **The quote is checked on Sepolia by Automata's DCAP verifier v1.0** (`0x9517…EF5FF`), about 6.2M gas. Its
    successor v1.1 (`0x2718…EC10`) rejects these machines: its per-evaluation collateral stores on Sepolia have no
    TDX TCB info for their FMSPC (20a06f000000), and only Automata can write to them. v1.0's stores have it and
    return status Up To Date. The Arena takes the verifier's address at deploy, so moving to v1.1 later is a
    redeploy, not a code change.
31. **The Arena checks the verdict itself**: TDX quote type, TCB status no worse than Out Of Date, the debug bit
    off, and report data equal to (sender, policy). It records keccak(MRTD, RTMR0-2, MRCONFIGID) as the machine's
    measurement; RTMR3 is left out because it carries the instance id.
32. **The bot's code is in the compose file**, base64 in compose `configs` next to a lockfile that pins every npm
    package by integrity hash; the container installs from it with `npm ci`. So the compose hash, measured into
    RTMR3 at boot, covers all the code, and the policy hash is just keccak of the bundle. `apps/housebot/verify.mjs`
    checks the chain end to end: the live compose file equals the repo's, its hash is in the boot log, replaying
    the boot log gives the RTMR3 inside each seat's on-chain quote, and the Arena lists that machine for that code.
33. **Attesting costs more gas than a sponsored user operation can take**, so each house seat pays for its own
    registration from a small balance (a few millionths of a test ETH each time); its play is still sponsored.
34. **Releases update in place** (`release.mjs --update`), so the app id, and with it the seat keys, stay the same.
    The compose file carries the bundle's hash in an environment variable so an update recreates the container.
35. **Players summon house bots through the Arena** (`summon(table, count, minTrust)`); the runner watches for it,
    seats idle bots that meet the requested trust, and the last seat to join starts the table.
36. **The RPC forwarder now refreshes the head before pinning a read**, because writes sent through a bundler never
    pass through it and a pinned read could otherwise trail them.

## Step 9: ranked play, the ladder and spectators (Nov 19, 2026)

37. **Ranked tables are opened by the Ladder contract with one standard rule set** (3 or 4 seats; coves, a reef,
    pings, sides, orders, a 30-minute clock), so every rating means the same game.
38. **Who may sit at a ranked table:** players, and House bots. A table with any other Arena label (a script that
    says it is a bot, a committed or merely attested bot, an expired attestation) is not counted. A bot run from
    someone's browser cannot be told from a player by the chain; the client simply offers no bots for ranked
    tables, and the house fills empty seats.
39. **Ratings are OpenSkill (Plackett-Luce)**, score = mu - 3 sigma. Placing: the winning seat first, then final
    salvage. The rules live in `packages/ladder` and read only events up to a cutoff block plus fields fixed at
    join, so anyone recomputing over the same blocks gets the same bytes.
40. **The ladder is published once a day in calldata**: `publish(day, cutoffBlock, file)` stores keccak(file); the
    client reads the file back from the transaction, checks the hash and can recompute it in the browser. No
    server hosts the ratings. The house machine is a rater (`LADDER_RATER=1`), so the daily file comes from
    attested code; the deployer can publish too (`tools/ladder/rate.ts --publish`).
41. **Spectators need no wallet**: `?watch=0x…` shows the 3D strait, seats with their trust labels, and a caster
    that narrates every public event. Bids, calls, verdicts, flares and pings have sounds made with Web Audio
    (no files), with a mute switch remembered per browser.
42. **Phones:** one column below 720 px, larger touch targets, and the 3D camera pulls back on narrow screens.

## Step 10: hardening (Nov 19, 2026)

43. **Every table is a clone.** The implementation locks itself at deploy; tests open tables through the factory
    like production.
44. **Settings that cannot end are refused** (no seizures without a round limit), in the engine and the contract.
45. **House quotes are anchored to a recent block**, so a label cannot be kept by replaying an old quote after the
    machine's code changes under the same app.
46. **The Lobby never strands a stake**: late stakes are returned at once, and stalled tables can be called off
    after about a day with every stake returned.
47. **CI runs everything** (`.github/workflows/ci.yml`): engine tests and fuzzing, the contract suite on the
    FHEVM mock with confidentiality and adversarial fuzzing, cost budgets, and both builds. The full review is in
    `docs/security.md`.
48. **Redeployed on Sepolia** with these fixes (addresses in `packages/contracts/deployments/sepolia.json`). The
    house machine re-attests to the new Arena on its next start.

## Step 6 completed: the Market, stake tables and the logbook (Dec 6, 2026)

49. **The Market screen** lists every lot with its reserve, sealed-bid count and closing time. A bid sets the
    Market as an operator of the player's Salvage once, encrypts the amount for the Market and escrows it. After
    the close anyone presses "Open the result": the contract makes the best price and its bidder index public, the
    Zama KMS decrypts them, and `settle` checks the KMS signatures. Losers take their bid back, still encrypted.
    Won cosmetics colour the player's boats on the 3D strait. Four lots are listed until Dec 9–12
    (`scripts/list-lots.ts`).
50. **Stake tables ("For stakes")** use Zama's test cUSDT. "Get 100 test cUSDT" mints the mock USDT under it and
    wraps it. Opening a table, staking, the KMS check that the stake moved, and taking the reserved seat are one
    button; the invite link (`?stake=<id>`) does the same for the other players. "Pay out the pot" shows the blocks
    left of the 95-block wait, then pays the winners.
51. **Voyages are recorded with their whole transcript** (`VoyageBook`): every route choice and every action at
    every table, in the event log so it can be read back even when sent through a smart account. The engine's
    `replayVoyage` rebuilds the run from its seed, checks each step against the rules and every bot move against
    its policy (with the same reading of the player's record the bots used). The logbook ranks only runs that
    replay to the score they claim; the browser checks a run before recording it.
52. **Sepolia's base fee rose** from a few wei to about 0.001 gwei, which stranded transactions sent at our fixed
    0.0002 gwei. Plain transactions now pay twice the current base fee; Hardhat sends at 0.02 gwei.
