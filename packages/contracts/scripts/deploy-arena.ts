// Deploys the Arena next to the existing table factory and records it in deployments/sepolia.json.
// The verifier is Automata's DCAP attestation v1.0 on Sepolia: its collateral covers the Phala Cloud machines
// we run on (v1.1's per-evaluation stores on Sepolia do not hold their TDX TCB info yet; see docs/decisions.md).
// Usage: npx hardhat run scripts/deploy-arena.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
const DCAP_V1_0_SEPOLIA = "0x95175096a9B74165BE0ac84260cc14Fc1c0EF5FF";
async function main() {
  const file = path.join(__dirname, "..", "deployments", "sepolia.json");
  const d = JSON.parse(fs.readFileSync(file, "utf8"));
  const a = await (await hre.ethers.getContractFactory("Arena")).deploy(DCAP_V1_0_SEPOLIA, d.contracts.TableFactory.address);
  const rc = await a.deploymentTransaction()!.wait();
  d.contracts.Arena = { address: await a.getAddress(), gas: Number(rc!.gasUsed), block: rc!.blockNumber };
  d.dcap = DCAP_V1_0_SEPOLIA;
  fs.writeFileSync(file, JSON.stringify(d, null, 2));
  console.log("Arena", await a.getAddress());
}
main();
