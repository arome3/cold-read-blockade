import { expect } from "chai";
import * as hre from "hardhat";
import {
  NONE,
  NO_MOVE,
  PHASE,
  decrypt8,
  defaultSettings,
  depth,
  deployTable,
  enc,
  gas,
  hcu,
  joinSeat,
  loadTraces,
  measure,
  moveInput,
  readBoat,
  relayVerdict,
  replayTrace,
} from "./lib/table";

/**
 * BlockadeTable against the engine.
 * - Differential: every bot table in fixtures/traces.json (made by tools/traces/make.ts) is replayed on the
 *   contract. After every action the public state, every boat's position, heat and grounding, every ping
 *   answer, verdict, spotted boat and side must match; at the end every order and every seat's salvage.
 *   Odd seeds run on clones opened by the TableFactory.
 * - Unit: the edge cases a trace never reaches.
 */
const traces = loadTraces();

describe("BlockadeTable", function () {
  let signers: any[];
  before(async function () {
    signers = await hre.ethers.getSigners();
  });

  describe("matches the engine on every bot table", function () {
    for (const tr of traces) {
      const label = `seed ${tr.seed}: ${tr.settings.seats} seats${tr.settings.crew ? ", crew" : ""}, ${tr.settings.coves} coves, ${tr.settings.reefs} reefs, ${tr.steps.length} actions`;
      it(label, async function () {
        await replayTrace(tr, signers);
      });
    }
  });

  describe("edge cases", function () {
    const fleet = [0, 0, 1, 3]; // Skiff, Skiff, Freighter, Runner
    const seat = (rows: number[], cols: number[], assignment = [0, 1, 2, 3], extra: any = {}) => ({ team: 0, fleet, rows, cols, assignment, ...extra });
    const rejects = async (p: Promise<any>, why = "should revert") => {
      let ok = false;
      try {
        await (await p).wait();
        ok = true;
      } catch {}
      expect(ok, why).to.eq(false);
    };

    async function twoSeats(o: any = {}) {
      const t = await deployTable(defaultSettings(o));
      await joinSeat(t, signers[1], seat([1, 2, 3, 4], [1, 1, 1, 1], [2, 3, 0, 1], { traits: [3, 0, 1, 0] }));
      await joinSeat(t, signers[2], seat([1, 1, 1, 1], [1, 2, 3, 4]));
      await (await t.start()).wait();
      return t;
    }

    it("deals hulls and flags by the hidden assignment", async function () {
      const t = await twoSeats();
      // seat 0: boat i = fleet[[2,3,0,1][i]] = Freighter, Runner, Skiff (lucky), Skiff; Freighter is quiet
      const want = [
        [2, 4],
        [1, 1],
        [1, 8],
        [1, 0],
      ];
      for (let b = 0; b < 4; b++) {
        const r = await readBoat(t, 0, b, signers[1]);
        expect([r.hull, r.flags]).to.deep.eq(want[b]);
      }
      expect(await decrypt8(t, await t.errorCode(0), signers[1])).to.eq(0);
    });

    it("an assignment that is not a permutation falls back and sets the error code", async function () {
      const t = await deployTable(defaultSettings());
      await joinSeat(t, signers[1], seat([1, 2, 3, 4], [1, 1, 1, 1], [2, 2, 0, 1]));
      expect(await decrypt8(t, await t.errorCode(0), signers[1])).to.eq(1);
      expect((await readBoat(t, 0, 2, signers[1])).hull).to.eq(2);
    });

    it("a cell off the chart wraps into it: only its low four bits count", async function () {
      const t = await deployTable(defaultSettings());
      await joinSeat(t, signers[1], { team: 0, fleet, cells: [17, 255, 3, 12], assignment: [0, 1, 2, 3] });
      expect((await readBoat(t, 0, 0, signers[1])).pos).to.deep.eq([1, 2]);
      expect((await readBoat(t, 0, 1, signers[1])).pos).to.deep.eq([4, 4]);
    });

    it("a bad direction or index is a stay with an error code; index 4 is a quiet no-move", async function () {
      const t = await twoSeats();
      await (await t.connect(signers[1]).bid(2, 0, NONE, NO_MOVE, "0x")).wait();
      let m = await moveInput(t, signers[2], { boat: 1, d1: 9, d2: 0 });
      await (await t.connect(signers[2]).bid(2, 1, NONE, m.h, m.proof)).wait();
      expect((await readBoat(t, 1, 1, signers[2])).pos).to.deep.eq([1, 2]);
      expect(await decrypt8(t, await t.errorCode(1), signers[2])).to.eq(1);
      m = await moveInput(t, signers[1]);
      await (await t.connect(signers[1]).bid(2, 2, NONE, m.h, m.proof)).wait();
      expect(await decrypt8(t, await t.errorCode(0), signers[1])).to.eq(0);
    });

    it("rejects wrong turns, low bids, impossible bids, calls with nothing to call, and unrouted calls", async function () {
      const t = await twoSeats();
      await rejects(t.connect(signers[2]).bid(2, 0, NONE, NO_MOVE, "0x"), "not seat 1's turn");
      await rejects(t.connect(signers[1]).bid(1, 0, NONE, NO_MOVE, "0x"), "below the opening minimum");
      await rejects(t.connect(signers[1]).bid(15, 0, NONE, NO_MOVE, "0x"), "more hulls than exist");
      await rejects(t.connect(signers[1]).challenge(NONE, NO_MOVE, "0x"), "nothing to call");
      await (await t.connect(signers[1]).bid(3, 4, NONE, NO_MOVE, "0x")).wait();
      const m = await moveInput(t, signers[2]);
      await rejects(t.connect(signers[2]).bid(3, 3, NONE, m.h, m.proof), "not higher");
      expect(Number(await t.maxQuantity())).to.eq(10);
      // the moves module is internal: calling it through the table must fail
      const moves = await hre.ethers.getContractAt("TableMoves", await t.getAddress());
      await rejects(moves.countAndSpot(), "moves module is not routed");
    });

    it("rejects a forged verdict, and a stuck round can be voided after the timeout", async function () {
      const t = await twoSeats({ verdictTimeout: 600 });
      await (await t.connect(signers[1]).bid(2, 0, NONE, NO_MOVE, "0x")).wait();
      const m = await moveInput(t, signers[2]);
      await (await t.connect(signers[2]).challenge(NONE, m.h, m.proof)).wait();
      await (await t.sweep()).wait();
      const handles: string[] = [...(await t.publishedHandles())];
      const pub = await hre.fhevm.publicDecrypt(handles);
      const forged = hre.ethers.AbiCoder.defaultAbiCoder().encode(["bool"], [!(pub.clearValues[handles[0]] as boolean)]);
      await rejects(t.finalize(forged, pub.decryptionProof), "forged verdict");
      await rejects(t.voidRound(), "too early to void");
      await hre.network.provider.send("evm_increaseTime", [601]);
      await hre.network.provider.send("evm_mine", []);
      await (await t.voidRound()).wait();
      expect(PHASE[Number(await t.phase())]).to.eq("bidding");
      expect(Number(await t.round())).to.eq(2);
      expect(Number(await t.toAct())).to.eq(0);
      const s1 = await t.seatInfo(1);
      expect(Number(s1.strikes)).to.eq(0);
    });

    it("sides: the verdict stays closed until every side is sealed, or the window closes", async function () {
      const t = await deployTable(defaultSettings({ seats: 3, sides: true, sideWindow: 60 }));
      await joinSeat(t, signers[1], seat([1, 1, 1, 1], [1, 2, 3, 4]));
      await joinSeat(t, signers[2], seat([2, 2, 2, 2], [1, 2, 3, 4]));
      await joinSeat(t, signers[3], seat([3, 3, 3, 3], [1, 2, 3, 4]));
      await (await t.start()).wait();
      await (await t.connect(signers[1]).bid(2, 0, NONE, NO_MOVE, "0x")).wait();
      const m = await moveInput(t, signers[2]);
      await (await t.connect(signers[2]).challenge(NONE, m.h, m.proof)).wait();
      expect(PHASE[Number(await t.phase())]).to.eq("sides");
      await rejects(t.closeSides(), "not swept yet");
      await (await t.sweep()).wait();
      await rejects(t.sweep(), "swept twice");
      expect(PHASE[Number(await t.phase())]).to.eq("sides");
      expect([...(await t.sidesOf())]).to.deep.eq([false, false, true, false]);
      // nothing is publicly decryptable yet
      let opened = true;
      try {
        await hre.fhevm.publicDecrypt([await t.verdict()]);
      } catch {
        opened = false;
      }
      expect(opened, "verdict must stay closed during sides").to.eq(false);
      await rejects(t.closeSides(), "window still open");
      const e = await enc(t, signers[1], [1]);
      await rejects(t.connect(signers[1]).sealSide(e.handles[0], e.inputProof), "the bidder cannot take a side");
      await hre.network.provider.send("evm_increaseTime", [61]);
      await hre.network.provider.send("evm_mine", []);
      await (await t.closeSides()).wait();
      const r = await relayVerdict(t);
      expect(r.pass).to.eq(true);
      expect(Number((await t.seatInfo(2)).salvage)).to.eq(0); // an unsealed side stays out
    });

    it("timeout: a player whose clock runs out is out, and the turn moves on", async function () {
      const t = await deployTable(defaultSettings({ seats: 3, timeBank: 100, timeIncrement: 10 }));
      for (let s = 0; s < 3; s++) await joinSeat(t, signers[s + 1], seat([s + 1, s + 1, s + 1, s + 1], [1, 2, 3, 4]));
      await (await t.start()).wait();
      await rejects(t.timeout(), "clock not run out");
      await hre.network.provider.send("evm_increaseTime", [101]);
      await hre.network.provider.send("evm_mine", []);
      await (await t.timeout()).wait();
      expect((await t.seatInfo(0)).out).to.eq(true);
      expect(Number(await t.toAct())).to.eq(1);
      expect(Number(await t.opener())).to.eq(1);
    });

    it("crew: a signal shows one boat, a whisper one lane, to the partner only", async function () {
      const t = await deployTable(defaultSettings({ seats: 3, crew: true, signalsPerSeat: 2, whispersPerSeat: 2 }));
      await joinSeat(t, signers[1], seat([1, 1, 1, 1], [1, 2, 3, 4], [0, 1, 2, 3], { team: 0 }));
      await joinSeat(t, signers[2], seat([2, 2, 2, 2], [1, 2, 3, 4], [0, 1, 2, 3], { team: 0 }));
      await joinSeat(t, signers[3], seat([3, 3, 3, 3], [1, 2, 3, 4], [0, 1, 2, 3], { team: 1 }));
      await (await t.start()).wait();
      await (await t.connect(signers[1]).signal(2)).wait();
      const h = await t.boatHandles(0, 2);
      expect(await decrypt8(t, h.cell, signers[2])).to.eq(2); // A3
      let bossReads = true;
      try {
        await decrypt8(t, h.cell, signers[3]);
      } catch {
        bossReads = false;
      }
      expect(bossReads, "the boss cannot read a signal").to.eq(false);
      const e = await enc(t, signers[2], [6]);
      await (await t.connect(signers[2]).whisper(e.handles[0], e.inputProof)).wait();
      expect(await decrypt8(t, (await t.seatHandles(1)).whisperLane, signers[1])).to.eq(6);
      await rejects(t.connect(signers[3]).signal(0), "the boss has no partner");
    });

    it("random start: coves, reefs and orders are drawn in range when nothing is preset", async function () {
      const t = await deployTable(defaultSettings({ coves: 2, reefs: 1, orders: true }));
      await joinSeat(t, signers[1], seat([1, 1, 1, 1], [1, 2, 3, 4]));
      await joinSeat(t, signers[2], { team: 0, fleet: [0, 0, 0, 0], rows: [2, 2, 2, 2], cols: [1, 2, 3, 4], assignment: [0, 1, 2, 3] });
      await measure("start (random secrets, 2 seats)", t.start());
      const sh = await t.seatHandles(1);
      const kind = await decrypt8(t, sh.orderKind, signers[2]);
      expect(kind).to.be.lessThan(8);
      expect([2, 7]).to.not.include(kind); // all Skiffs: no Freighter or Ghost orders
      expect(await decrypt8(t, sh.orderN, signers[2])).to.be.lessThan(8);
    });

    it("seats each player once and checks fleets and traits", async function () {
      const t = await deployTable(defaultSettings());
      await joinSeat(t, signers[1], seat([1, 1, 1, 1], [1, 2, 3, 4]));
      await rejects(joinSeat(t, signers[1], seat([1, 1, 1, 1], [1, 2, 3, 4])), "seated twice");
      await rejects(joinSeat(t, signers[2], { team: 0, fleet: [1, 1, 0, 0], rows: [1, 1, 1, 1], cols: [1, 2, 3, 4], assignment: [0, 1, 2, 3] }), "two Freighters");
      await rejects(joinSeat(t, signers[2], seat([1, 1, 1, 1], [1, 2, 3, 4], [0, 1, 2, 3], { traits: [4, 0, 0, 0] })), "no such trait");
    });
  });

  after(function () {
    const lines = Object.entries(hcu).map(([k, xs]) => {
      const max = Math.max(...xs);
      const d = Math.max(...depth[k]);
      const g = Math.max(...gas[k]);
      return "  " + k.padEnd(34) + `${max.toLocaleString()}`.padStart(12) + ` (${((100 * max) / 20_000_000).toFixed(1)}%)`.padEnd(9) + `  depth ${d.toLocaleString()} (${((100 * d) / 5_000_000).toFixed(1)}%)`.padEnd(26) + `  gas ${g.toLocaleString()} (${((100 * g) / 16_777_216).toFixed(0)}% of cap)`.padEnd(30) + `  ${xs.length} runs`;
    });
    console.log("\n  Max per action (limits: 20M HCU and 5M depth per transaction; 16,777,216 gas per transaction)\n" + lines.join("\n"));
  });
});
