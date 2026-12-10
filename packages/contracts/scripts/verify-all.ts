// Verifies every deployed contract on Etherscan (Sepolia). Needs ETHERSCAN_API_KEY in the repo's .env.
// Usage: npx hardhat run scripts/verify-all.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
async function main() {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "sepolia.json"), "utf8"));
  const c = d.contracts;
  const quick = {
    seats: 3, openingMin: 2, strikes: 2, maxRounds: 0, heatLimit: 3, coves: 2, reefs: 1, pingsPerSeat: 1, signalsPerSeat: 0,
    whispersPerSeat: 0, movement: true, crew: false, seizeOnLoss: true, sides: true, orders: true, verdictTimeout: 1800,
    sideWindow: 90, timeBank: 1800, timeIncrement: 30,
  };
  const jobs: [string, string, any[]][] = [
    ["TableSetup", c.TableSetup.address, []],
    ["TableMoves", c.TableMoves.address, []],
    ["TableExtras", c.TableExtras.address, []],
    ["TableSettle", c.TableSettle.address, []],
    ["BlockadeTable", c.BlockadeTable.address, [c.TableSetup.address, c.TableMoves.address, c.TableExtras.address, c.TableSettle.address]],
    ["TableFactory", c.TableFactory.address, [c.BlockadeTable.address]],
    ["Salvage", c.Salvage.address, [c.TableFactory.address]],
    ["Market", c.Market.address, [c.Salvage.address]],
    ["Lobby", c.Lobby.address, [c.TableFactory.address, d.stakeToken, quick]],
    ["Arena", c.Arena.address, [d.dcap, c.TableFactory.address]],
    ["Ladder", c.Ladder.address, [c.TableFactory.address]],
    ["VoyageBook", c.VoyageBook.address, []],
  ];
  const only = process.env.ONLY?.split(",");
  for (const [name, address, args] of jobs) {
    if (only && !only.includes(name)) continue;
    try {
      await hre.run("verify:verify", { address, constructorArguments: args });
      console.log("verified", name);
    } catch (e: any) {
      const m = String(e?.message ?? e);
      console.log(/already verified/i.test(m) ? `already verified ${name}` : `FAILED ${name}: ${m.slice(0, 300)}`);
    }
  }
}
main();
