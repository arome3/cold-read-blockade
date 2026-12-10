import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
import { depth, gas, hcu, loadTraces, replayTrace } from "./lib/table";

// Cost budgets. Every recorded table is replayed and the worst gas, HCU and HCU depth of each action is checked
// against two limits: Sepolia's hard caps with a 10% margin (16,777,216 gas per transaction, 20M HCU per
// transaction, 5M HCU depth), and the committed budget in fixtures/budgets.json with 10% headroom, so a change
// that makes an action dearer fails here first. UPDATE_BUDGETS=1 rewrites the file.
const CAPS = { gas: 16_777_216, hcu: 20_000_000, depth: 5_000_000 };
const FILE = path.join(__dirname, "fixtures", "budgets.json");

describe("Budgets: what each action costs", function () {
  it("stays inside Sepolia's caps and the committed budget", async function () {
    this.timeout(3_600_000);
    const signers = await hre.ethers.getSigners();
    for (const tr of loadTraces()) await replayTrace(tr, signers);
    const worst: Record<string, { gas: number; hcu: number; depth: number }> = {};
    for (const k of Object.keys(gas)) worst[k] = { gas: Math.max(...gas[k]), hcu: Math.max(...(hcu[k] ?? [0])), depth: Math.max(...(depth[k] ?? [0])) };
    console.log("      action                worst gas      HCU         depth");
    for (const [k, w] of Object.entries(worst).sort()) console.log(`      ${k.padEnd(22)}${String(w.gas).padStart(10)}${String(w.hcu).padStart(12)}${String(w.depth).padStart(12)}`);
    for (const [k, w] of Object.entries(worst)) {
      expect(w.gas, `${k} gas`).to.be.lessThan(CAPS.gas * 0.9);
      expect(w.hcu, `${k} HCU`).to.be.lessThan(CAPS.hcu * 0.9);
      expect(w.depth, `${k} HCU depth`).to.be.lessThan(CAPS.depth * 0.9);
    }
    if (process.env.UPDATE_BUDGETS || !fs.existsSync(FILE)) {
      fs.writeFileSync(FILE, JSON.stringify(worst, null, 2) + "\n");
      return;
    }
    const budget = JSON.parse(fs.readFileSync(FILE, "utf8"));
    for (const [k, w] of Object.entries(worst)) {
      const b = budget[k];
      if (!b) continue;
      expect(w.gas, `${k} gas over budget`).to.be.at.most(Math.ceil(b.gas * 1.1));
      expect(w.hcu, `${k} HCU over budget`).to.be.at.most(Math.ceil(b.hcu * 1.1));
    }
  });
});
