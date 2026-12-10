import { expect } from "chai";
import * as hre from "hardhat";
import { BotSeat, playTable } from "../scripts/lib/botseat";
import { defaultSettings, deployTable } from "./lib/table";

/** Bots that see only what their seat may see play whole tables on the contracts, start to settle. */
describe("Bots play whole tables on chain", function () {
  const tables = [
    { seats: 3, policies: ["clerk", "fence", "colonel"], settings: { coves: 2, reefs: 1, sides: true, orders: true } },
    { seats: 2, policies: ["runner", "captain"], settings: { coves: 1, reefs: 0, sides: true, orders: true } },
    { seats: 4, policies: ["simple", "fence", "clerk", "runner"], settings: { coves: 2, reefs: 1, sides: true, orders: true, heatLimit: 2 } },
  ];
  for (const [i, spec] of tables.entries()) {
    it(`${spec.seats} bots: ${spec.policies.join(", ")}`, async function () {
      const signers = await hre.ethers.getSigners();
      const t = await deployTable(defaultSettings({ seats: spec.seats, ...spec.settings }), undefined, i % 2 === 0);
      const fleets = [[0, 0, 1, 3], [0, 2, 1, 3], [0, 0, 0, 0], [1, 0, 2, 0]];
      const bots = spec.policies.map((p, k) => new BotSeat(t, signers[k + 1], { policy: p, fleet: fleets[k], seed: 100 * i + k }));
      for (const b of bots) await b.join();
      await (await t.start()).wait();
      await playTable(t, bots);
      expect(Number(await t.phase())).to.eq(5);
      for (const b of bots) expect((await t.seatInfo(b.seat)).settled).to.eq(true);
    });
  }
});
