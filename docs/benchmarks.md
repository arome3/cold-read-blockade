# Benchmarks

What Cold Read: Blockade costs and how fast it plays on Zama FHEVM. Two sources:

- **Every action, worst case**: every recorded bot table (`packages/contracts/test/fixtures/traces.json`) replayed on
  the FHEVM mock, the worst gas, HCU and HCU depth of each action kept in
  `packages/contracts/test/fixtures/budgets.json`. CI fails if an action passes 90% of a Sepolia cap or grows more
  than 10% (`npm run test:budget`). HCU on the mock matches Sepolia exactly; gas on Sepolia is lower.
- **Sepolia, measured**: Zama's coprocessors, KMS and relayer on the real testnet (details in `docs/spikes.md`).

## Sepolia's caps

| Limit | Value |
| --- | --- |
| Gas per transaction (EIP-7825) | 16,777,216 |
| HCU per transaction | 20,000,000 |
| HCU depth per transaction | 5,000,000 |

## Every action against the caps (worst case, mock)

| Action | Gas | HCU | HCU depth | Gas cap | HCU cap | Depth cap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| call carrying the second move | 9,179,182 | 5,334,292 | 1,634,998 | 55% | 27% | 33% |
| bid carrying the second move | 8,478,064 | 5,087,262 | 1,634,998 | 51% | 25% | 33% |
| sweep (4 seats) | 8,397,932 | 5,523,032 | 321,000 | 50% | 28% | 6% |
| join | 8,285,213 | 4,529,712 | 532,900 | 49% | 23% | 11% |
| move first (running hot) | 8,206,634 | 4,780,258 | 1,532,000 | 49% | 24% | 31% |
| bid with a move | 7,982,786 | 4,688,228 | 1,457,998 | 48% | 23% | 29% |
| call with a move | 7,969,174 | 4,713,256 | 1,457,998 | 47% | 24% | 29% |
| sweep (3 seats) | 5,966,732 | 4,112,932 | 321,000 | 36% | 21% | 6% |
| settle (judge one order) | 5,351,323 | 3,671,104 | 593,000 | 32% | 18% | 12% |
| sweep (2 seats) | 4,865,582 | 2,921,932 | 283,900 | 29% | 15% | 6% |
| preset secrets | 3,315,363 | 434,000 | 31,000 | 20% | 2% | 1% |
| reveal secrets | 2,982,072 | 0 | 0 | 18% | 0% | 0% |
| ping | 2,691,455 | 1,215,036 | 278,932 | 16% | 6% | 6% |
| reveal moves | 2,659,599 | 0 | 0 | 16% | 0% | 0% |
| seal a side | 1,227,455 | 107,032 | 107,000 | 7% | 1% | 2% |
| start (4 seats) | 1,198,876 | 440,192 | 220,000 | 7% | 2% | 4% |
| start (3 seats) | 1,151,764 | 440,192 | 220,000 | 7% | 2% | 4% |
| start (2 seats) | 867,237 | 330,160 | 220,000 | 5% | 2% | 4% |
| finalize | 360,108 | 0 | 0 | 2% | 0% | 0% |
| bid (opening) | 353,200 | 79,000 | 79,000 | 2% | 0% | 2% |
| record a settle | 266,563 | 0 | 0 | 2% | 0% | 0% |

The heaviest action, a call that carries a second move, uses 55% of the gas cap and a third of the depth cap.
Moves are heavy because a hidden move updates position, heat, hull, reefs and coves on encrypted values without
revealing which boat moved; `sweep` counts every boat of every seat in a lane (16 boats at four seats) with
`FHE.sum`; `join` encrypts and stores eight values. Splitting a turn into `moveFirst`, the bid or call, and
`sweep` in their own transactions is what keeps a four-seat table under Sepolia's per-transaction gas cap.

## Speed on Sepolia

| Step | Median | Range |
| --- | ---: | --- |
| Encrypt an input (browser + relayer proof) | 7.9 s | 7.7–8.0 s |
| A transaction confirms | 4.3 s | 3.9–12.2 s |
| Public decryption ready after a call | 5.8 s | 5.4–7.7 s |
| User decryption of a value | 4–8 s | |
| **Whole verdict: call → decryption → finalize** | **17.0 s** | 15.8–21.1 s |

A player's action takes about 12 seconds (8 to encrypt, 4 to confirm). A full three-seat table takes 10–16
minutes on Sepolia, most of it waiting for blocks:

| Table | Time |
| --- | ---: |
| Engine trace replayed on Sepolia (3 seats, coves, reef, pings, sides, orders, settle, reveal) | 10.5 min |
| Browser game against two in-browser bots | ~12 min |
| Against two attested house bots (Phala TDX) | 12.3 min |
| Ranked table, three players, after hardening | 9.9 min |

## Gas on Sepolia (measured)

| Action | Gas |
| --- | ---: |
| Join (place four boats, encrypted) | 3.5M–9.7M |
| Hidden move | 3.4M |
| Call (move + 16-boat count) | 4.4M |
| Finalize a verdict | 0.47M |
| Ping | 0.52M |
| Reveal everything after the game | 8.3M |
| Verify a TDX quote (Automata DCAP v1.0) | 6.18M |
| Record a voyage (6.5 KB transcript in the log) | 1.10M |

At Sepolia's base fee (a few wei to about 0.001 gwei) a whole table costs well under 0.001 test ETH; players and
bots pay nothing, since a paymaster sponsors their transactions (EIP-7702).

## Off chain

| Check | Scale | Time |
| --- | --- | --- |
| Rules fuzzing (random tables, invariants, illegal actions) | 3,000 tables | 67 s |
| Contract fuzzing (forbidden calls on live tables) | 20 tables, 2,130 calls | 2 min |
| Confidentiality audit (ACL of every secret after every action) | 1 table, every step | 6 s |
| Ladder recomputed in the browser from chain events | 1 day | seconds |
| Voyage replay (rules and every bot move) | 10 tables | under 100 ms |
