// Deploys the table modules, the BlockadeTable implementation and the TableFactory, and funds the seat wallets.
// Usage: npx hardhat run scripts/deploy.ts --network sepolia
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";

async function main() {
  const [deployer, ...seats] = await hre.ethers.getSigners();
  const net = await hre.ethers.provider.getNetwork();
  console.log(`network ${hre.network.name} (${net.chainId}), deployer ${deployer.address}`);
  console.log(`balance ${hre.ethers.formatEther(await hre.ethers.provider.getBalance(deployer.address))} ETH`);
  const out: any = { network: hre.network.name, chainId: Number(net.chainId), deployer: deployer.address, at: new Date().toISOString(), contracts: {} };
  const deploy = async (name: string, args: any[] = []) => {
    const t0 = Date.now();
    const c: any = await (await hre.ethers.getContractFactory(name)).deploy(...args);
    await c.waitForDeployment();
    const addr = await c.getAddress();
    const receipt = await hre.ethers.provider.getTransactionReceipt(c.deploymentTransaction().hash);
    out.contracts[name] = { address: addr, gas: Number(receipt!.gasUsed), block: receipt!.blockNumber };
    console.log(`  ${name.padEnd(14)} ${addr}  gas ${receipt!.gasUsed}  ${((Date.now() - t0) / 1000).toFixed(1)} s`);
    return addr;
  };
  const setup = await deploy("TableSetup");
  const moves = await deploy("TableMoves");
  const extras = await deploy("TableExtras");
  const settle = await deploy("TableSettle");
  const impl = await deploy("BlockadeTable", [setup, moves, extras, settle]);
  const factory = await deploy("TableFactory", [impl]);
  const salvage = await deploy("Salvage", [factory]);
  const market = await deploy("Market", [salvage]);
  // ante tables stake Sepolia's test cUSDT (its underlying token is publicly mintable)
  const cusdt = process.env.STAKE_TOKEN ?? "0x4E7B06D78965594eB5EF5414c357ca21E1554491";
  const quick = {
    seats: 3, openingMin: 2, strikes: 2, maxRounds: 0, heatLimit: 3, coves: 2, reefs: 1, pingsPerSeat: 1, signalsPerSeat: 0,
    whispersPerSeat: 0, movement: true, crew: false, seizeOnLoss: true, sides: true, orders: true, verdictTimeout: 1800,
    sideWindow: 90, timeBank: 1800, timeIncrement: 30,
  };
  await deploy("Lobby", [factory, cusdt, quick]);
  out.stakeToken = cusdt;
  const sal: any = await hre.ethers.getContractAt("Salvage", salvage);
  await (await sal.setMinter(deployer.address, true)).wait();
  void market;

  // seat wallets get a little gas each; Sepolia fees are near zero at the configured price
  const topUp = hre.ethers.parseEther(process.env.SEAT_FUND_ETH ?? "0.00003");
  out.seats = [];
  for (const s of seats) {
    const bal = await hre.ethers.provider.getBalance(s.address);
    if (bal < topUp) await (await deployer.sendTransaction({ to: s.address, value: topUp - bal })).wait();
    out.seats.push(s.address);
  }
  console.log(`  seats funded: ${out.seats.join(", ")}`);
  const file = path.join(__dirname, "..", "deployments", `${hre.network.name}.json`);
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
