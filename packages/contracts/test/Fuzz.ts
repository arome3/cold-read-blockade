import { expect } from "chai";
import * as hre from "hardhat";
import { BotSeat } from "../scripts/lib/botseat";
import { defaultSettings, deployTable } from "./lib/table";

// Adversarial fuzzing: while bots play real tables, outsiders and out-of-turn seats throw calls at the table that
// the rules forbid. Every one must revert and leave the table exactly as it was.
const PHASES = ["none", "open", "bidding", "sides", "awaiting", "finished"];

class Rng {
  constructor(private s: number) {}
  next() {
    this.s = (this.s * 1103515245 + 12345) & 0x7fffffff;
    return this.s / 0x7fffffff;
  }
  int(n: number) {
    return Math.floor(this.next() * n);
  }
  pick<T>(xs: T[]) {
    return xs[this.int(xs.length)];
  }
}

async function digest(t: any, seats: number) {
  const parts: any[] = [await t.phase(), await t.round(), await t.toAct(), await t.hasBid(), await t.joined(), await t.opener(), await t.swept(), await t.moveLogLength(), await t.winnerTeam()];
  for (let i = 0; i < seats; i++) {
    const x = await t.seatInfo(i);
    parts.push(x.strikes, x.out, x.pingsLeft, x.salvage, x.settled, x.sideSealed, x.secondMoves, [...x.alive].join(""), x.pendingSurrender);
  }
  return parts.map(String).join("|");
}

async function enc(t: any, who: any, n: number, rng: Rng) {
  const i = hre.fhevm.createEncryptedInput(await t.getAddress(), who.address);
  for (let k = 0; k < n; k++) i.add8(rng.int(16));
  return i.encrypt();
}

describe("Fuzz: forbidden calls never change a table", function () {
  // FUZZ_SEEDS=40 for a long run; the default keeps the suite quick
  const n = Number(process.env.FUZZ_SEEDS ?? 6);
  for (const seed of Array.from({ length: n }, (_, i) => 7001 + i)) {
    it(`seed ${seed}: outsiders, out-of-turn seats and bad arguments all revert, at every step`, async function () {
      this.timeout(3_600_000);
      const rng = new Rng(seed);
      const s = await hre.ethers.getSigners();
      const seats = 3;
      const t = await deployTable(defaultSettings({ seats, strikes: 3, coves: 2, reefs: 1, sides: true, orders: true, pingsPerSeat: 1 }), undefined, true);
      const bots = ["clerk", "fence", "colonel"].map((p, k) => new BotSeat(t, s[k + 1], { policy: p, seed: seed * 10 + k }));
      for (const b of bots) await b.join();
      await (await t.start()).wait();
      const outsider = s[9];
      const creator = s[0];
      let tried = 0;
      const tally: Record<string, number> = {};

      /** One forbidden call for the table as it stands now, or null when none applies. */
      async function attack(): Promise<{ name: string; run: () => Promise<any> } | null> {
        const phase = PHASES[Number(await t.phase())];
        const toAct = Number(await t.toAct());
        const notActing = bots.filter((b) => b.seat !== toAct).map((b) => s[b.seat + 1]);
        const inSides: boolean[] = phase === "sides" ? [...(await t.sidesOf())] : [];
        const choices: { name: string; run: () => Promise<any> }[] = [
          { name: "outsider bids", run: async () => { const e = await enc(t, outsider, 3, rng); return t.connect(outsider).bid(2, 0, 255, e.handles, e.inputProof); } },
          { name: "outsider calls", run: async () => { const e = await enc(t, outsider, 3, rng); return t.connect(outsider).challenge(255, e.handles, e.inputProof); } },
          { name: "outsider moves", run: async () => { const e = await enc(t, outsider, 3, rng); return t.connect(outsider).moveFirst(255, e.handles, e.inputProof); } },
          { name: "outsider pings", run: async () => { const e = await enc(t, outsider, 1, rng); return t.connect(outsider).ping(0, e.handles[0], e.inputProof); } },
          { name: "outsider seals a side", run: async () => { const e = await enc(t, outsider, 1, rng); return t.connect(outsider).sealSide(e.handles[0], e.inputProof); } },
          { name: "outsider joins a started table", run: async () => { const e = await enc(t, outsider, 8, rng); return t.connect(outsider).join(0, [0, 0, 1, 3], [0, 0, 0, 0], e.handles, e.inputProof); } },
          { name: "start again", run: async () => t.connect(rng.pick([outsider, creator])).start() },
          { name: "re-initialize", run: async () => t.connect(outsider).initialize(defaultSettings({ seats: 2 }), [0, 1, 2, 3].map(() => ({ freeExtraMove: false, pingEveryRound: false, extraPings: 0 })), outsider.address) },
          { name: "outsider allows players", run: async () => t.connect(outsider).allowPlayers([outsider.address]) },
          { name: "forged verdict", run: async () => t.connect(outsider).finalize(hre.ethers.AbiCoder.defaultAbiCoder().encode(["bool", "uint8[8]", "uint8[4]"], [rng.int(2) === 1, [1, 2, 3, 4, 5, 6, 7, 8], [0, 1, 2, 0]]), "0x" + "11".repeat(65)) },
          { name: "forged settlement", run: async () => t.connect(outsider).recordSettle(rng.int(seats), hre.ethers.AbiCoder.defaultAbiCoder().encode(["bool", "uint8"], [true, 3]), "0x" + "22".repeat(65)) },
        ];
        if (phase !== "finished") {
          choices.push(
            { name: "audit before the end", run: async () => t.connect(outsider).revealSecrets() },
            { name: "void a round early", run: async () => t.connect(outsider).voidRound() },
            { name: "settle before the end", run: async () => t.connect(outsider).settle(rng.int(seats)) },
          );
        }
        if (phase === "bidding" && notActing.length) {
          const who = rng.pick(notActing);
          choices.push(
            { name: "bid out of turn", run: async () => { const e = await enc(t, who, 3, rng); return t.connect(who).bid(1 + rng.int(8), rng.int(8), 255, e.handles, e.inputProof); } },
            { name: "call out of turn", run: async () => { const e = await enc(t, who, 3, rng); return t.connect(who).challenge(255, e.handles, e.inputProof); } },
          );
          const actor = s[toAct + 1];
          choices.push(
            { name: "bid in a lane that does not exist", run: async () => { const e = await enc(t, actor, 3, rng); return t.connect(actor).bid(3, 8 + rng.int(200), 255, e.handles, e.inputProof); } },
            { name: "bid zero hulls", run: async () => { const e = await enc(t, actor, 3, rng); return t.connect(actor).bid(0, 0, 255, e.handles, e.inputProof); } },
            { name: "ping yourself", run: async () => { const e = await enc(t, actor, 1, rng); return t.connect(actor).ping(toAct, e.handles[0], e.inputProof); } },
            { name: "ping a seat that does not exist", run: async () => { const e = await enc(t, actor, 1, rng); return t.connect(actor).ping(seats + rng.int(4), e.handles[0], e.inputProof); } },
          );
        }
        if (phase === "sides") {
          const outside = bots.filter((b) => !inSides[b.seat]).map((b) => s[b.seat + 1]);
          if (outside.length) {
            const who = rng.pick(outside);
            choices.push({ name: "seal a side without a stake in it", run: async () => { const e = await enc(t, who, 1, rng); return t.connect(who).sealSide(e.handles[0], e.inputProof); } });
          }
        }
        if (phase !== "bidding") {
          const who = s[rng.int(seats) + 1];
          choices.push({ name: "bid outside bidding", run: async () => { const e = await enc(t, who, 3, rng); return t.connect(who).bid(3, 0, 255, e.handles, e.inputProof); } });
        }
        return rng.pick(choices);
      }

      for (let idle = 0, steps = 0; idle < 200 && steps < 400; ) {
        for (let k = 0; k < 6; k++) {
          const a = await attack();
          if (!a) continue;
          const before = await digest(t, seats);
          let ok = false;
          try {
            await (await a.run()).wait();
            ok = true;
          } catch {}
          expect(ok, `${a.name} went through`).to.eq(false);
          expect(await digest(t, seats), `${a.name} changed the table`).to.eq(before);
          tried++;
          tally[a.name] = (tally[a.name] ?? 0) + 1;
        }
        let acted = false;
        for (const b of bots) acted = (await b.step()) || acted;
        if (acted) {
          idle = 0;
          steps++;
        } else idle++;
        if (PHASES[Number(await t.phase())] === "finished" && (await Promise.all(bots.map(async (b) => (await t.seatInfo(b.seat)).settled))).every(Boolean)) break;
      }
      expect(PHASES[Number(await t.phase())]).to.eq("finished");
      console.log(`      ${tried} forbidden calls, all refused: ${Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(", ")}`);
    });
  }
});
