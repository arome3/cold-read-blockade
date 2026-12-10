// Writes the table and factory ABIs and the Sepolia addresses for the client.
// Usage: npx hardhat run scripts/export-abi.ts
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
import { tableAbi } from "../test/lib/table";
async function main() {
  const out = {
    table: await tableAbi(),
    factory: (await hre.artifacts.readArtifact("TableFactory")).abi,
    lobby: (await hre.artifacts.readArtifact("Lobby")).abi,
    salvage: (await hre.artifacts.readArtifact("Salvage")).abi,
    market: (await hre.artifacts.readArtifact("Market")).abi,
    arena: (await hre.artifacts.readArtifact("Arena")).abi,
    ladder: (await hre.artifacts.readArtifact("Ladder")).abi,
    voyagebook: (await hre.artifacts.readArtifact("VoyageBook")).abi,
    sepolia: JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "sepolia.json"), "utf8")),
  };
  const file = path.join(__dirname, "..", "..", "..", "apps", "prototype", "src", "chain", "contracts.json");
  fs.writeFileSync(file, JSON.stringify(out));
  console.log(`wrote ${file}: ${out.table.length} table entries`);
}
main();
