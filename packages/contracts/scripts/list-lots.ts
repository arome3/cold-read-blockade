// Lists the Market's lots: fleet cosmetics sold by sealed bid for salvage. The proceeds are burned (no seller).
// Usage: npx hardhat run scripts/list-lots.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
const LOTS: [string, number, number][] = [
  ["Hull paint: Night Heron", 2, 3],
  ["Lantern: Harmattan amber", 3, 4],
  ["Pennant: Green Kite", 2, 5],
  ["Wake: Moonlit silver", 4, 6],
];
async function main() {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "sepolia.json"), "utf8"));
  const m = await hre.ethers.getContractAt("Market", d.contracts.Market.address);
  for (const [item, reserve, days] of LOTS) {
    await (await m.list(item, reserve, days * 86400, hre.ethers.ZeroAddress)).wait();
    console.log("listed", item, "reserve", reserve, "for", days, "days");
  }
  console.log("lots", Number(await m.lotCount()));
}
main();
