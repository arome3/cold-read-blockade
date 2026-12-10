// Prints a table's public state. Usage: TABLE=0x... npx hardhat run scripts/inspect.ts --network sepolia
import * as hre from "hardhat";
import { tableAbi } from "../test/lib/table";
async function main() {
  const t: any = new hre.ethers.Contract(process.env.TABLE!, await tableAbi(), (await hre.ethers.getSigners())[0]);
  const ph = ["none", "open", "bidding", "sides", "awaiting", "finished"][Number(await t.phase())];
  console.log({ phase: ph, round: Number(await t.round()), toAct: Number(await t.toAct()), swept: await t.swept(), sides: [...(await t.sidesOf())], caller: Number(await t.caller()) });
  for (let s = 0; s < 3; s++) {
    const x = await t.seatInfo(s);
    console.log(s, { strikes: Number(x.strikes), out: x.out, sealed: x.sideSealed, salvage: Number(x.salvage) });
  }
  console.log("published", (await t.publishedHandles()).length);
}
main();
