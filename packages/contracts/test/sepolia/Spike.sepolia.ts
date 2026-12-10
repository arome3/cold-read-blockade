import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";

/**
 * Spike 2: the same patterns as the mock spike, on Sepolia, with real coprocessors, KMS and relayer.
 * Measures HCU, gas, confirmation time and the verdict round trip (call -> public decryption -> finalize).
 * Run: npm run test:sepolia -w @blockade/contracts
 */
const ROUND_TRIPS = Number(process.env.ROUND_TRIPS ?? 5);
const rows: Array<Record<string, string | number>> = [];
const trips: Array<{ confirmMs: number; decryptMs: number; finalizeMs: number; totalMs: number }> = [];

describe("Spike 2: Sepolia", function () {
  let spike: any;
  let addr: string;
  let me: any;

  before(async function () {
    if (hre.network.name !== "sepolia") this.skip();
    [me] = await hre.ethers.getSigners();
    console.log(`  deployer ${me.address}, balance ${hre.ethers.formatEther(await hre.ethers.provider.getBalance(me.address))} ETH`);
    const t0 = Date.now();
    spike = await (await hre.ethers.getContractFactory("Spike")).deploy();
    await spike.waitForDeployment();
    addr = await spike.getAddress();
    console.log(`  Spike deployed at ${addr} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  });

  async function send(name: string, txp: Promise<any>) {
    const t0 = Date.now();
    const tx = await txp;
    const receipt = await tx.wait();
    const ms = Date.now() - t0;
    let globalHCU = -1;
    let depth = -1;
    try {
      const info = hre.fhevm.computeTransactionHCU(receipt);
      globalHCU = info.globalHCU;
      depth = info.maxHCUDepth;
    } catch {}
    rows.push({ action: name, hcu: globalHCU, depth, gas: Number(receipt.gasUsed), confirmS: +(ms / 1000).toFixed(1), tx: receipt.hash });
    return receipt;
  }

  /** The coprocessor computes after the transaction; a decryption can fail until it has. Retry for up to 5 minutes. */
  async function retry<T>(label: string, f: () => Promise<T>): Promise<T> {
    const t0 = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const v = await f();
        rows.push({ action: label, hcu: 0, depth: 0, gas: 0, confirmS: +((Date.now() - t0) / 1000).toFixed(1), tx: "" });
        return v;
      } catch (err: any) {
        if (Date.now() - t0 > 300_000) throw err;
        if (attempt === 0) console.log(`  waiting for ${label}: ${String(err?.shortMessage ?? err?.message ?? err).slice(0, 160)}`);
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
  }

  async function enc(values: number[]) {
    const t0 = Date.now();
    const input = hre.fhevm.createEncryptedInput(addr, me.address);
    for (const v of values) input.add8(v);
    const out = await input.encrypt();
    rows.push({ action: `encrypt ${values.length} values (client + relayer)`, hcu: 0, depth: 0, gas: 0, confirmS: +((Date.now() - t0) / 1000).toFixed(1), tx: "" });
    return out;
  }

  it("places four seats", async function () {
    for (let s = 0; s < 4; s++) {
      const vals: number[] = [];
      for (let b = 0; b < 4; b++) vals.push(b + 1, s + 1);
      const e = await enc(vals);
      await send("place four boats", spike.place(s, e.handles.slice(0, 8), e.inputProof));
    }
  });

  it("hidden move lands and the owner can decrypt it", async function () {
    const e = await enc([1, 2]);
    const rc = await send("hidden move (gathered)", spike.move2(0, e.handles[0], e.handles[1], e.inputProof));
    // public RPCs load-balance; read at the receipt's block so a stale node cannot answer
    const h = await spike.row(1, { blockTag: rc.blockNumber });
    const r = Number(await retry("user decryption after a move", () => hre.fhevm.userDecryptEuint(FhevmType.euint8, h, addr, me)));
    expect(r).to.eq(3);
  });

  it(`verdict round trip, ${ROUND_TRIPS} times`, async function () {
    for (let k = 0; k < ROUND_TRIPS; k++) {
      // alternate the boat so each call really moves something
      const e = await enc([k % 4, 0]);
      const t0 = Date.now();
      const rcCall = await send("call (move + count 16 with sum)", spike.callSum(0, e.handles[0], e.handles[1], e.inputProof, 3, 4));
      const t1 = Date.now();
      const handle = await spike.lastVerdict({ blockTag: rcCall.blockNumber });
      const pub: any = await retry("public decryption of a verdict", () => hre.fhevm.publicDecrypt([handle]));
      const t2 = Date.now();
      const rcFin = await send("finalize (checkSignatures)", spike.finalize(pub.clearValues[handle] as boolean, pub.decryptionProof));
      const t3 = Date.now();
      trips.push({ confirmMs: t1 - t0, decryptMs: t2 - t1, finalizeMs: t3 - t2, totalMs: t3 - t0 });
      expect(await spike.verdictKnown({ blockTag: rcFin.blockNumber })).to.eq(true);
      console.log(`  trip ${k + 1}: call ${((t1 - t0) / 1000).toFixed(1)} s, decrypt ${((t2 - t1) / 1000).toFixed(1)} s, finalize ${((t3 - t2) / 1000).toFixed(1)} s`);
    }
  });

  it("ping and shuffle", async function () {
    const rp = await send("ping (isIn over 12)", spike.ping(0, 2));
    const ph = await spike.lastPing({ blockTag: rp.blockNumber });
    expect(await retry("user decryption of a ping", () => hre.fhevm.userDecryptEbool(ph, addr, me))).to.eq(true);
    const rs = await send("shuffle (rand16 rem 24)", spike.shuffleRem());
    const ch = await spike.lastClassOrder({ blockTag: rs.blockNumber });
    const v = Number(await retry("user decryption of a shuffle", () => hre.fhevm.userDecryptEuint(FhevmType.euint8, ch, addr, me)));
    expect(v).to.be.lessThan(24);
  });

  after(function () {
    if (hre.network.name !== "sepolia") return;
    const seen = new Map<string, Array<Record<string, string | number>>>();
    for (const r of rows) seen.set(String(r.action), [...(seen.get(String(r.action)) ?? []), r]);
    const med = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    const lines = ["| Action | HCU | Depth | Gas | Seconds (median) | Runs |", "| --- | ---: | ---: | ---: | ---: | ---: |"];
    for (const [name, rs] of seen) {
      const r = rs[0];
      lines.push(`| ${name} | ${Number(r.hcu) > 0 ? Number(r.hcu).toLocaleString() : "—"} | ${Number(r.depth) > 0 ? Number(r.depth).toLocaleString() : "—"} | ${Number(r.gas) > 0 ? Number(r.gas).toLocaleString() : "—"} | ${med(rs.map((x) => Number(x.confirmS)))} | ${rs.length} |`);
    }
    if (trips.length) {
      const t = (k: keyof (typeof trips)[0]) => trips.map((x) => x[k] / 1000);
      lines.push("", "| Verdict round trip | Median s | Min s | Max s |", "| --- | ---: | ---: | ---: |");
      for (const [label, k] of [["Call confirmed", "confirmMs"], ["Public decryption ready", "decryptMs"], ["Finalize confirmed", "finalizeMs"], ["Total", "totalMs"]] as const) {
        const xs = t(k);
        lines.push(`| ${label} | ${med([...xs]).toFixed(1)} | ${Math.min(...xs).toFixed(1)} | ${Math.max(...xs).toFixed(1)} |`);
      }
    }
    const out = [`Spike contract: ${addr}`, `Run at: ${new Date().toISOString()}`, "", ...lines, ""].join("\n");
    console.log("\n" + out);
    fs.writeFileSync(path.join(__dirname, "..", "..", "sepolia-results.md"), out);
  });
});
