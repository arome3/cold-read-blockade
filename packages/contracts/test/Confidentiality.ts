import { expect } from "chai";
import * as hre from "hardhat";
import { BotSeat } from "../scripts/lib/botseat";
import { defaultSettings, deployTable } from "./lib/table";

// The Zama ACL on the local network: who may decrypt a handle, and whether anyone may.
const ACL = "0x50157CFfD6bBFA2DECe204a89ec419c23ef5755D";
const ACL_ABI = ["function isAllowed(bytes32 handle, address account) view returns (bool)", "function isAllowedForDecryption(bytes32 handle) view returns (bool)"];
const ZERO = "0x" + "00".repeat(32);

describe("Confidentiality: who can read what, at every step of a table", function () {
  it("a seat's boats, placement, order and answers are readable by that seat only, and by nobody publicly until the audit", async function () {
    this.timeout(1_800_000);
    const s = await hre.ethers.getSigners();
    const acl = new hre.ethers.Contract(ACL, ACL_ABI, s[0]);
    const t = await deployTable(defaultSettings({ seats: 3, coves: 2, reefs: 1, sides: true, orders: true, pingsPerSeat: 1 }), undefined, true);
    const bots = ["clerk", "fence", "colonel"].map((p, k) => new BotSeat(t, s[k + 1], { policy: p, seed: 5100 + k }));
    for (const b of bots) await b.join();
    await (await t.start()).wait();
    const players = bots.map((b) => s[b.seat + 1].address);
    const outsiders = [s[0].address /* the creator */, s[9].address];

    /** Every secret handle of every seat, with the seat it belongs to. */
    async function secrets() {
      const out: { h: string; owner: number; what: string }[] = [];
      for (let seat = 0; seat < 3; seat++) {
        for (let b = 0; b < 4; b++) {
          const bh = await t.boatHandles(seat, b);
          out.push({ h: bh.cell, owner: seat, what: `boat ${b} cell` }, { h: bh.state, owner: seat, what: `boat ${b} state` }, { h: bh.hull, owner: seat, what: `boat ${b} hull` });
          const ph = await t.placementHandles(seat, b);
          out.push({ h: ph.cell0, owner: seat, what: `boat ${b} start` }, { h: ph.assign, owner: seat, what: `boat ${b} class` });
        }
        const sh = await t.seatHandles(seat);
        for (const k of ["finds", "orderKind", "orderN", "pingAnswer", "side"]) out.push({ h: sh[k], owner: seat, what: k });
      }
      return out.filter((x) => x.h !== ZERO);
    }
    async function audit(when: string) {
      const hz = await t.hazardHandles();
      for (const h of [...hz.coves, ...hz.reefs].filter((h: string) => h !== ZERO)) {
        for (const a of [...players, ...outsiders]) expect(await acl.isAllowed(h, a), `${when}: a hazard readable by ${a}`).to.eq(false);
        expect(await acl.isAllowedForDecryption(h), `${when}: a hazard public`).to.eq(false);
      }
      const finished = Number(await t.phase()) === 5;
      for (const x of await secrets()) {
        // a seat's finds are opened when it settles, after the end
        if (x.what === 'finds' && finished) continue;
        // a sealed side is opened with the patrol's verdict, by design; everything else stays closed
        if (x.what !== 'side') expect(await acl.isAllowedForDecryption(x.h), `${when}: seat ${x.owner} ${x.what} public`).to.eq(false);
        for (const [i, a] of players.entries()) if (i !== x.owner) expect(await acl.isAllowed(x.h, a), `${when}: seat ${x.owner} ${x.what} readable by seat ${i}`).to.eq(false);
        for (const a of outsiders) expect(await acl.isAllowed(x.h, a), `${when}: seat ${x.owner} ${x.what} readable by ${a}`).to.eq(false);
      }
      const n = Number(await t.moveLogLength());
      for (const h of n ? await t.moveLog(0, n) : []) for (const a of outsiders) expect(await acl.isAllowed(h, a), `${when}: a logged move readable by ${a}`).to.eq(false);
      return n;
    }

    let steps = 0;
    let audits = 0;
    for (let idle = 0; idle < 200; ) {
      let acted = false;
      for (const b of bots) acted = (await b.step()) || acted;
      if (acted) {
        idle = 0;
        steps++;
        await audit(`step ${steps}`);
        audits++;
      } else idle++;
      if (Number(await t.phase()) === 5 && (await Promise.all(bots.map(async (b) => (await t.seatInfo(b.seat)).settled))).every(Boolean)) break;
    }
    expect(Number(await t.phase())).to.eq(5);
    expect(audits).to.be.greaterThan(5);

    // the audit opens everything to everyone, after the end and never before
    await (await t.revealSecrets()).wait();
    for (const x of await secrets()) if (!/finds|pingAnswer|side/.test(x.what)) expect(await acl.isAllowedForDecryption(x.h), `after the audit: seat ${x.owner} ${x.what}`).to.eq(true);
    const hz = await t.hazardHandles();
    for (const h of [...hz.coves, ...hz.reefs].filter((h: string) => h !== ZERO)) expect(await acl.isAllowedForDecryption(h)).to.eq(true);
  });

  it("the audit cannot be run before the table ends", async function () {
    const s = await hre.ethers.getSigners();
    const t = await deployTable(defaultSettings({ seats: 2 }), undefined, true);
    const bots = ["clerk", "fence"].map((p, k) => new BotSeat(t, s[k + 1], { policy: p, seed: 5200 + k }));
    for (const b of bots) await b.join();
    await (await t.start()).wait();
    let reverted = false;
    try {
      await (await t.revealSecrets()).wait();
    } catch {
      reverted = true;
    }
    expect(reverted).to.eq(true);
    reverted = false;
    try {
      await (await t.revealMoves(0, 10)).wait();
    } catch {
      reverted = true;
    }
    expect(reverted).to.eq(true);
  });
});
