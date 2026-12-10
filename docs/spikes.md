# Spikes

## Spike 1: testing on FHEVM v0.13 (Nov 17, 2026) — passed

**Question.** `@fhevm/hardhat-plugin` 0.4.2, the stable release, still expects `@fhevm/solidity` 0.11 and the
retired relayer SDK. Can contracts built on `@fhevm/solidity` 0.13.4 be tested locally?

**Answer: yes.** The plugin's `alpha` release, 0.13.0-1 (Sep 25, 2026), targets v0.13. It peers on
`@fhevm/sdk` 0.13.4 and Hardhat 2, and runs v0.13 contracts in a local mock with cleartext host contracts.
Encrypted inputs, user decryption, public decryption with a KMS proof, `FHE.checkSignatures`, `FHE.sum`,
`FHE.isIn` and bounded randomness all work. It also reports HCU per transaction, so costs can be measured
locally before Sepolia.

**Setup notes**

- Versions are pinned exactly in `packages/contracts/package.json`; the plugin is an alpha.
- `binaries.soliditylang.org` is not reachable from every machine, so `hardhat.config.ts` compiles with solc-js
  0.8.28 from npm.
- The cheaper move needs `viaIR` (stack too deep otherwise).
- TypeScript stays on 5.9: ts-node does not work with TypeScript 7.

**What the spike contract checks** (`contracts/spikes/Spike.sol`, 7 tests, all passing)

1. Four seats place four boats each; values out of range are clamped into the chart.
2. A hidden move by encrypted boat index moves only that boat, clamps at the edge, and a stay changes nothing.
   A bad direction does not revert: it becomes a stay and sets an encrypted error code only the sender can read.
3. A call counts 16 boats in a row with `FHE.sum`, compares with the bid, and the verdict decrypts publicly.
   `finalize` accepts the KMS-signed result and rejects a forged one.
4. Counting with chained `add` gives the same answer.
5. A ping with `FHE.isIn` over the other 12 boats, readable only by the pinger.
6. The class shuffle stays in 0..23 over repeated draws.

## Costs measured in the mock

| Action | HCU | Depth | Share of 20M limit | Spec estimate |
| --- | ---: | ---: | ---: | ---: |
| Place four boats | 1,384,000 | 173,000 | 6.9% | 1.2M |
| Hidden move, naive (move every boat) | 3,824,160 | 462,032 | 19.1% | — |
| Hidden move, gather and write back | 2,333,992 | 607,900 | 11.7% | 2.5M |
| Count 16 boats with `FHE.sum` | about 1,060,000 | — | 5.3% | — |
| Count 16 boats with chained `add` | 2,252,512 | 1,427,032 | 11.3% | — |
| Ping over 12 boats with `FHE.isIn` | 148,032 | 148,032 | 0.7% | 1.3M |
| Shuffle, 32-draw with fold | 237,000 | 162,000 | 1.2% | — |
| Shuffle, 16-bit draw mod 24 | 603,032 | 603,032 | 3.0% | 1.7–2.1M per seat |
| `finalize` (`checkSignatures`) | 0 | 0 | 0% | — |

**What this changes**

- **Use `FHE.sum` for counts.** Half the HCU of chained `add` and about a sixth of the depth.
- **Use `FHE.isIn` for pings.** About a tenth of the estimate.
- **Use the gathered move.** 39% cheaper than moving every boat. A call with the gathered move and a 16-boat
  count comes to about 3.4M HCU (17% of the limit), well under the 8.2M estimate, so a call can carry two moves.
- **Shuffle with a 16-bit draw mod 24.** The fold version is cheaper but not uniform (orderings 16 to 23 come up
  twice as often). The mod-24 version is biased by under 0.04%.
- **Gas, not HCU, may be the tighter limit.** A hidden move uses about 3.5M gas and a call about 6.5M. Fine for Sepolia's
  200M-gas blocks, but it sets the paymaster's budget.

These are the plugin's own cost tables. Spike 2 checks them against Sepolia.

## Spike 2: costs and speed on Sepolia (Nov 18, 2026) — passed

The same contract on Sepolia, with Zama's real coprocessors, KMS and relayer: 4 tests passing, 5 full verdict
round trips. Contract `0x8AF68b5408b3aa08B2B07a59ace6E47022CCbA33`. Raw results:
`docs/sepolia-spike-2026-11-18.md`. Run it with `npm run test:sepolia -w @blockade/contracts`.

**Sepolia's real limits**, read from the HCULimit contract (`0xa109…0A22`):

| Limit | Value |
| --- | --- |
| HCU per transaction | 20,000,000 |
| HCU depth per transaction | 5,000,000 (it applies on Sepolia, not only devnet) |
| HCU per block | No cap (the maximum uint48) |

**HCU** matches the mock exactly, and every transaction stayed well inside the limits. The deepest one, a call, is
696,064 deep: 14% of the depth limit.

**Gas on Sepolia** is lower than in the mock:

| Action | Gas |
| --- | ---: |
| Place four boats | 3,515,578 |
| Hidden move | 3,357,345 |
| Call (move + 16-boat count) | 4,403,686 |
| Finalize | 468,622 |
| Ping | 522,451 |
| Shuffle | 459,249 |

**Speed**

| Step | Median | Range |
| --- | ---: | --- |
| Encrypt an input (client + relayer proof) | 7.9 s | 7.7–8.0 s |
| A transaction confirms | 4.3 s | 3.9–12.2 s |
| Public decryption ready after a call | 5.8 s | 5.4–7.7 s |
| User decryption of a value | 4–8 s | |
| **Whole verdict: call → decryption → finalize** | **17.0 s** | 15.8–21.1 s |

**What this changes**

- **A verdict takes about 17 seconds, not 30.** The verdict sequence in the client is tuned to that.
- **An action takes about 12 seconds**: 8 to encrypt, 4 to confirm. Encryption can start while the player is still
  choosing, so most of it can be hidden.
- **Depth is a real limit on Sepolia.** At 14% for a call it is not close, but the cost budget in CI now checks
  depth as well as total HCU.
- **Gas is near free** (the base fee is a few wei). Ethers adds a 1 gwei tip by default, which drained the first
  0.05 ETH in two runs; the Sepolia config now sets 0.002 gwei. A full run of this spike then costs about
  0.00014 ETH.

**Lessons for the client and services**

- Public RPCs balance load across nodes, so a read straight after a transaction can come from a node that has not
  seen it. Reads after a write must use the receipt's block number.
- An ACL grant takes a few seconds to reach the KMS, so a user decryption straight after a transaction can be
  refused once. The client retries quietly.
- Hardhat ignores HTTPS proxies. `tools/rpc/forward.mjs` is a small local forwarder for machines behind one.

## A full table on Sepolia (Nov 18, 2026) — matched the engine

Engine trace seed 1000 (3 seats, 2 coves, a reef, pings, a second move, sides, orders, settle and reveal) was
played on a table cloned from the deployed `TableFactory` and matched the engine at every step. 10.5 minutes in
all, most of it waiting for blocks. Results: `docs/sepolia-table-2026-11-18.md`. Run it again with
`TRACE_SEED=1000 npm run test:sepolia-table -w @blockade/contracts` (through `tools/rpc/forward.mjs` behind a proxy).

Real gas on Sepolia is lower than in the mock: the heaviest action was a join (9.7M), then the reveal (8.3M);
bids, calls and moves were 6.2M or less. A verdict decrypted in about 6 seconds.

Deployed contracts are listed in `packages/contracts/deployments/sepolia.json`.

## A full game in the browser on Sepolia (Nov 18, 2026)

"Play on Sepolia" played a whole table from a headless Chromium: the player's wallet opened a table on the
factory, paid two in-browser bots their gas, and all three joined with encrypted boats. Four calls followed,
with a sealed side on each, two PASS and two SEIZED verdicts relayed by the callers, two knockouts, and the
settle. About 12 minutes in all. Screenshot: `docs/sepolia-browser-game.png`.

Fixes found on the way: transactions get 30% gas headroom (an estimate for `start` was 3% short and the
transaction ran out of gas); a reverted receipt is an error; player actions take priority over the screen's
refresh loop; the screen's reads go out as one multicall.

## Attested house bots on Phala Cloud (Nov 18, 2026) — passed

- A probe machine (`tools/phala/probe.mjs`) posted a TDX quote on Sepolia. Automata DCAP v1.1 returned `TCBR`
  (no TDX TCB levels for FMSPC 20a06f000000 in its eval-20 store; eval 17-19, 21 failed on QE identity). Its
  versioned stores are write-protected (`Unauthorized`); the permissionless v1.0 store would take Intel's fresh
  TCB info but the upsert needs 17.9M gas, over the 16.7M transaction cap. v1.0's verifier already accepted the
  quote: **6,183,558 gas, status Up To Date.**
- `apps/housebot` deployed to a `tdx.small` machine ($0.058/hour) on node prod5 (US-West). Three seats derived
  their keys in the machine and registered in the Arena (`0x26A4…6002`) with real quotes; after the release was
  listed, all three read House. `node apps/housebot/verify.mjs` passes every check.
- Full tables against the house through `summon`: first with the runner outside a TEE (Committed seats), then
  with the seats in the TDX machine (`apps/housebot/dist/selftest.mjs`, TRUST=4): table `0x6Cf2…6D44` finished
  in 736 s, every house move made inside the machine. The browser shows each house seat as "house bot · TDX
  attested" (`docs/house-table.png`).

## Ranked play and the ladder on Sepolia (Nov 19, 2026)

- Ladder `0x54F4…4Be9`. A three-player ranked table (`0xE5Cd…D572`) played through on Sepolia while a browser
  watched it at `?watch=` (`docs/spectator.png`, `docs/spectator-phone.png`). The first ladder (day 20776) was
  published from the deployer with that table not yet counted (its last seat settled after the cutoff); the
  browser recomputed the file from the chain and got identical bytes (`docs/ladder.png`). The table counts from
  the next day's file.

## After hardening: the redeployed suite on Sepolia (Nov 19, 2026)

- A full three-player ranked table on the new deployment (`0x6623…E4Cb`) finished in 593 s; the day's ladder
  was published with it counted (3 players, 1 game), and `tools/ladder/rate.mts --check` recomputed identical
  bytes from the chain.

## The Market, stake tables and the logbook on Sepolia (Dec 6, 2026)

- **Logbook**: a daily-strait voyage played by an engine policy (10 tables, lost in act 3, score 230) was recorded
  gas-free; its 6.5 KB transcript cost 1.10M gas, and the logbook read it back from the event and replayed it:
  verified.
- **Market** (browser, `docs/market.png`): 10 Salvage minted to a test player; sealed bids on a trial lot and on
  "Hull paint: Night Heron"; after the trial lot closed, "Open the result" closed it, had the KMS open the price
  and the winner, and settled it: sold to the bidder for 3.
- **Stake tables**: two players took 10 test cUSDT each from the faucet, staked 2 cUSDT each through the Lobby
  (each stake checked by the KMS), played the table out, and 95 blocks after the end the pot was paid: balances
  went from 10 / 10 to 12 / 8. In the browser, "Get 100 test cUSDT", "Open a stake table" and the seat came in one
  flow (`docs/stakes.png`), with the invite link `?stake=1`.
