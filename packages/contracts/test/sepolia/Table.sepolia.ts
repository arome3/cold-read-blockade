import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
import { defaultSettings, depth, gas, hcu, loadTraces, openOnFactory, replayTrace, seconds } from "../lib/table";

/**
 * A whole engine trace played on Sepolia: a table opened on the deployed TableFactory, four seat wallets, real
 * coprocessors, KMS and relayer. The same checks as the mock replay, with boats checked at the end only (each
 * decryption takes seconds on a live network).
 * Run: TRACE_SEED=1000 npm run test:sepolia-table -w @blockade/contracts
 */
describe("A full table on Sepolia", function () {
  it("replays an engine trace and matches it", async function () {
    if (hre.network.name !== "sepolia") this.skip();
    const dep = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "deployments", "sepolia.json"), "utf8"));
    const seed = Number(process.env.TRACE_SEED ?? 1000);
    const tr = loadTraces().find((x: any) => x.seed === seed);
    const signers = await hre.ethers.getSigners();
    const started = Date.now();
    let table = "";
    await replayTrace(
      tr,
      signers,
      async (s, m) => {
        const t = await openOnFactory(dep.contracts.TableFactory.address, defaultSettings(s), m);
        table = await t.getAddress();
        console.log(`  table ${table}`);
        return t;
      },
      { boatsEveryStep: false, log: (m) => console.log(`  ${((Date.now() - started) / 1000).toFixed(0)}s ${m}`) },
    );
    const lines = [`Table ${table} (trace seed ${seed}), ${((Date.now() - started) / 60000).toFixed(1)} minutes`, "", "| Action | Max HCU | Max depth | Max gas | Median seconds | Runs |", "| --- | ---: | ---: | ---: | ---: | ---: |"];
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
    for (const k of Object.keys(seconds)) {
      const h = hcu[k] ? Math.max(...hcu[k]).toLocaleString() : "—";
      const d = depth[k] ? Math.max(...depth[k]).toLocaleString() : "—";
      const g = gas[k] ? Math.max(...gas[k]).toLocaleString() : "—";
      lines.push(`| ${k} | ${h} | ${d} | ${g} | ${med(seconds[k]).toFixed(1)} | ${seconds[k].length} |`);
    }
    const out = lines.join("\n") + "\n";
    console.log("\n" + out);
    fs.writeFileSync(path.join(__dirname, "..", "..", "sepolia-table-results.md"), out);
  });
});
