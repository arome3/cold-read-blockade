# House bots

Bots that play Cold Read: Blockade from sealed Intel TDX machines on Phala Cloud, with on-chain proof of the code
they run.

- `src/main.ts` derives one key per seat inside the machine, attests each in the Arena with a TDX quote bound to
  (seat address, policy hash), then joins tables that summon it and plays them with the engine's policies. Like any
  player, it decrypts only its own boats.
- `src/dstack.ts` talks to the machine's guest agent (keys and quotes).
- `build.mjs` bundles it, reusing the browser client's chain code with the Node relayer.
- `release.mjs` writes `release/docker-compose.yml` (bundle and pinned lockfile inside) and deploys it;
  `--update` ships a new build to the same app, keeping the seat keys.
- `verify.mjs` checks a running release end to end from public data.
- `dist/selftest.mjs` opens a table on Sepolia, summons two house bots and plays the third seat.

Outside a TEE, `HOUSE_KEYS=0x..,0x..,0x.. node dist/housebot.mjs` runs the same bots as Committed seats.

The machine also publishes the daily ladder (`LADDER_RATER=1`; its first seat is a rater in the Ladder contract).
When the machine has been stopped with `tools/phala/power.mjs stop`, ship the current build before starting it
again (`node release.mjs --update`), then list the new release once the seats have attested
(`BOT=<seat 0> npx hardhat run scripts/set-release.ts --network sepolia` in packages/contracts).
