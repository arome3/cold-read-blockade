// Lists the running house bot release in the Arena, so its attested bots read as House.
// The measurement is taken from a bot that attested from the release's machine; the release record says which
// compose file (by hash) and which bot code (by policy hash) it is.
// Usage: BOT=0x.. npx hardhat run scripts/set-release.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";
async function main() {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "deployments", "sepolia.json"), "utf8"));
  const rel = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "..", "apps", "housebot", "release", "release.json"), "utf8"));
  const arena = await hre.ethers.getContractAt("Arena", d.contracts.Arena.address);
  const [bot] = await arena.botOf(process.env.BOT!);
  if (bot.policy !== rel.policy_hash) throw new Error(`bot runs ${bot.policy}, release is ${rel.policy_hash}`);
  const uri = `https://github.com/arome3/cold-read-blockade/tree/main/apps/housebot/release (app ${rel.app_id})`;
  await (await arena.setRelease(bot.measurement, "0x" + rel.compose_hash, rel.policy_hash, uri, true)).wait();
  console.log("release", bot.measurement, "compose", rel.compose_hash, "trust now", Number(await arena.trustOf(process.env.BOT!)));
}
main();
