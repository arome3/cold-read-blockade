// Tops up the seat wallets from the deployer. Usage: SEAT_FUND_ETH=0.00006 npx hardhat run scripts/fund-seats.ts --network sepolia
import * as hre from "hardhat";
async function main() {
  const [deployer, ...seats] = await hre.ethers.getSigners();
  const target = hre.ethers.parseEther(process.env.SEAT_FUND_ETH ?? "0.00006");
  for (const s of seats) {
    const bal = await hre.ethers.provider.getBalance(s.address);
    if (bal < target) await (await deployer.sendTransaction({ to: s.address, value: target - bal })).wait();
    console.log(s.address, hre.ethers.formatEther(await hre.ethers.provider.getBalance(s.address)));
  }
  console.log("deployer", hre.ethers.formatEther(await hre.ethers.provider.getBalance(deployer.address)));
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
