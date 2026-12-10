import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import * as hre from "hardhat";

const LIMIT = 20_000_000;
const results: Array<[string, number, number, number]> = [];

describe("Spike: FHEVM v0.13 in mock mode", function () {
  let spike: any;
  let addr: string;
  let alice: any;

  async function hcu(name: string, txp: Promise<any>) {
    const tx = await txp;
    const receipt = await tx.wait();
    const info = hre.fhevm.computeTransactionHCU(receipt);
    results.push([name, info.globalHCU, info.maxHCUDepth, Number(receipt.gasUsed)]);
    return receipt;
  }

  async function enc(values: number[]) {
    const input = hre.fhevm.createEncryptedInput(addr, alice.address);
    for (const v of values) input.add8(v);
    return input.encrypt();
  }

  async function rowOf(i: number) {
    return Number(await hre.fhevm.userDecryptEuint(FhevmType.euint8, await spike.row(i), addr, alice));
  }
  async function colOf(i: number) {
    return Number(await hre.fhevm.userDecryptEuint(FhevmType.euint8, await spike.col(i), addr, alice));
  }

  before(async function () {
    [alice] = await hre.ethers.getSigners();
    spike = await (await hre.ethers.getContractFactory("Spike")).deploy();
    await spike.waitForDeployment();
    addr = await spike.getAddress();
    await hre.fhevm.assertCoprocessorInitialized(spike, "Spike");
  });

  it("places four seats of boats (8 values, one proof each)", async function () {
    // seat s, boat b at row (b+1), col (s+1); values out of range are clamped into 1..4
    for (let s = 0; s < 4; s++) {
      const vals: number[] = [];
      for (let b = 0; b < 4; b++) vals.push(b + 1, s + 1);
      if (s === 3) vals[0] = 9; // clamps to row 4
      const e = await enc(vals);
      await hcu(`place (seat ${s})`, spike.place(s, e.handles.slice(0, 8), e.inputProof));
    }
    expect(await rowOf(0)).to.eq(1);
    expect(await colOf(5)).to.eq(2);
    expect(await rowOf(12)).to.eq(4);
  });

  it("hidden move: moves only the chosen boat, clamps at the edge, stay is harmless", async function () {
    let e = await enc([1, 2]); // seat 0, boat 1 (row 2) moves down
    await hcu("move", spike.move(0, e.handles[0], e.handles[1], e.inputProof));
    expect(await rowOf(1)).to.eq(3);
    expect(await rowOf(0)).to.eq(1);
    expect(await rowOf(2)).to.eq(3);

    e = await enc([0, 1]); // boat 0 at row 1 moves up: clamped
    await spike.move(0, e.handles[0], e.handles[1], e.inputProof).then((t: any) => t.wait());
    expect(await rowOf(0)).to.eq(1);

    e = await enc([2, 0]); // stay
    await spike.move(0, e.handles[0], e.handles[1], e.inputProof).then((t: any) => t.wait());
    expect(await rowOf(2)).to.eq(3);
    expect(Number(await hre.fhevm.userDecryptEuint(FhevmType.euint8, await spike.lastError(), addr, alice))).to.eq(0);

    e = await enc([2, 7]); // bad direction: encrypted error, no revert, no move
    await spike.move(0, e.handles[0], e.handles[1], e.inputProof).then((t: any) => t.wait());
    expect(await rowOf(2)).to.eq(3);
    expect(Number(await hre.fhevm.userDecryptEuint(FhevmType.euint8, await spike.lastError(), addr, alice))).to.eq(1);
  });

  it("cheaper move gives the same result", async function () {
    let e = await enc([1, 1]); // boat 1 back up to row 2
    await hcu("move (gather, move once, write back)", spike.move2(0, e.handles[0], e.handles[1], e.inputProof));
    expect(await rowOf(1)).to.eq(2);
    expect(await rowOf(0)).to.eq(1);
    e = await enc([1, 2]); // and down again to row 3
    await spike.move2(0, e.handles[0], e.handles[1], e.inputProof).then((t: any) => t.wait());
    expect(await rowOf(1)).to.eq(3);
    expect(await colOf(1)).to.eq(1);
  });

  it("call with FHE.sum: verdict decrypts publicly and finalize checks KMS signatures", async function () {
    // rows now: seat0 = 1,3,3,4 ; seat1 = 1,2,3,4 ; seat2 = 1,2,3,4 ; seat3 = 4,2,3,4
    const e = await enc([3, 4]); // seat 0, boat 3 moves right (row unchanged)
    await hcu("call (move + count 16 with sum)", spike.callSum(0, e.handles[0], e.handles[1], e.inputProof, 3, 5));
    const handle = await spike.lastVerdict();
    const pub = await hre.fhevm.publicDecrypt([handle]);
    const verdict = pub.clearValues[handle] as boolean;
    expect(verdict).to.eq(true); // row 3 holds 5 boats, bid 5
    await hcu("finalize (checkSignatures)", spike.finalize(verdict, pub.decryptionProof));
    expect(await spike.verdictKnown()).to.eq(true);
    expect(await spike.verdictValue()).to.eq(true);
    let forged = false;
    try {
      await (await spike.finalize(false, pub.decryptionProof)).wait();
      forged = true;
    } catch {}
    expect(forged, "a forged verdict must revert").to.eq(false);
  });

  it("call with chained add gives the same answer", async function () {
    await hcu("count 16 with chained add", spike.callAdd(3, 6));
    const handle = await spike.lastVerdict();
    const pub = await hre.fhevm.publicDecrypt([handle]);
    expect(pub.clearValues[handle]).to.eq(false);
  });

  it("ping with FHE.isIn over 12 boats", async function () {
    await hcu("ping (isIn over 12)", spike.ping(0, 2));
    expect(await hre.fhevm.userDecryptEbool(await spike.lastPing(), addr, alice)).to.eq(true);
  });

  it("class shuffle stays in 0..23", async function () {
    for (let k = 0; k < 6; k++) {
      await hcu("shuffle (rand + fold)", spike.shuffle());
      const v = Number(await hre.fhevm.userDecryptEuint(FhevmType.euint8, await spike.lastClassOrder(), addr, alice));
      expect(v).to.be.lessThan(24);
    }
    for (let k = 0; k < 3; k++) {
      await hcu("shuffle (rand16 rem 24)", spike.shuffleRem());
      const v = Number(await hre.fhevm.userDecryptEuint(FhevmType.euint8, await spike.lastClassOrder(), addr, alice));
      expect(v).to.be.lessThan(24);
    }
  });

  after(function () {
    const seen = new Set<string>();
    console.log("\n  HCU per transaction (limit 20,000,000)");
    console.log("  " + "action".padEnd(36) + "HCU".padStart(12) + "depth".padStart(12) + "% limit".padStart(9) + "gas".padStart(11));
    for (const [n, h, d, g] of results) {
      const key = n.replace(/ \(seat \d\)/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      console.log("  " + key.padEnd(36) + h.toLocaleString().padStart(12) + d.toLocaleString().padStart(12) + ((100 * h) / LIMIT).toFixed(1).padStart(8) + "%" + g.toLocaleString().padStart(11));
    }
  });
});
