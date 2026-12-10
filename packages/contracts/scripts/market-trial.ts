// Test setup for the Market screen: gives a player some Salvage and lists a short trial lot.
// Usage: TO=0x.. AMOUNT=10 MINUTES=4 npx hardhat run scripts/market-trial.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
async function main() {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "sepolia.json"), "utf8"));
  const [me] = await hre.ethers.getSigners();
  const s = await hre.ethers.getContractAt("Salvage", d.contracts.Salvage.address);
  if (!(await s.minter(me.address))) await (await s.setMinter(me.address, true)).wait();
  await (await s.mint(process.env.TO!, Number(process.env.AMOUNT ?? 10))).wait();
  const m = await hre.ethers.getContractAt("Market", d.contracts.Market.address);
  await (await m.list("Harbour pass (trial lot)", 1, Number(process.env.MINUTES ?? 4) * 60, hre.ethers.ZeroAddress)).wait();
  console.log("minted", process.env.AMOUNT ?? 10, "to", process.env.TO, "; trial lot", Number(await m.lotCount()) - 1);
}
main();
