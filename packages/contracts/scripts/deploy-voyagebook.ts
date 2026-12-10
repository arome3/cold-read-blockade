// Deploys the VoyageBook and records it in deployments/sepolia.json.
// Usage: npx hardhat run scripts/deploy-voyagebook.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
async function main() {
  const file = path.join(__dirname, "..", "deployments", "sepolia.json");
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  const b = await (await hre.ethers.getContractFactory("VoyageBook")).deploy();
  const rc = await b.deploymentTransaction()!.wait();
  d.contracts.VoyageBook = { address: await b.getAddress(), gas: Number(rc!.gasUsed), block: rc!.blockNumber };
  fs.writeFileSync(file, JSON.stringify(d, null, 2));
  console.log("VoyageBook", await b.getAddress());
}
main();
