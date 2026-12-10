// Sends ETH from the deployer. Usage: TO=0x.. ETH=0.0001 npx hardhat run scripts/send.ts --network sepolia
import * as hre from "hardhat";
async function main() {
  const [d] = await hre.ethers.getSigners();
  await (await d.sendTransaction({ to: process.env.TO!, value: hre.ethers.parseEther(process.env.ETH!) })).wait();
  console.log("deployer", hre.ethers.formatEther(await hre.ethers.provider.getBalance(d.address)), "to", hre.ethers.formatEther(await hre.ethers.provider.getBalance(process.env.TO!)));
}
main();
