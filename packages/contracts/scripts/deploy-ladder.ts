// Deploys the Ladder next to the existing factory, lets the house's first seat publish ratings too, and records it.
// Usage: HOUSE_RATER=0x.. npx hardhat run scripts/deploy-ladder.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
async function main() {
  const file = path.join(__dirname, "..", "deployments", "sepolia.json");
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  const l = await (await hre.ethers.getContractFactory("Ladder")).deploy(d.contracts.TableFactory.address);
  const rc = await l.deploymentTransaction()!.wait();
  d.contracts.Ladder = { address: await l.getAddress(), gas: Number(rc!.gasUsed), block: rc!.blockNumber };
  if (process.env.HOUSE_RATER) await (await l.setRater(process.env.HOUSE_RATER, true)).wait();
  fs.writeFileSync(file, JSON.stringify(d, null, 2));
  console.log("Ladder", await l.getAddress());
}
main();
