import "@fhevm/hardhat-plugin";
import "@nomicfoundation/hardhat-ethers";
import "@nomicfoundation/hardhat-verify";
import { HardhatUserConfig, subtask } from "hardhat/config";
import { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } from "hardhat/builtin-tasks/task-names";
import * as dotenv from "dotenv";
import { keccak256, concat, toUtf8Bytes } from "ethers";
import path from "path";

// The deployer key lives in the repo root .env, which git ignores.
dotenv.config({ path: path.join(__dirname, "..", "..", ".env") });

// binaries.soliditylang.org is not reachable from every machine; use solc-js from npm instead.
subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args: { solcVersion: string }, _hre, runSuper) => {
  if (args.solcVersion === "0.8.28") {
    return { compilerPath: require.resolve("solc/soljson.js"), isSolcJs: true, version: args.solcVersion, longVersion: "0.8.28+commit.7893614a" };
  }
  return runSuper();
});

const key = process.env.DEPLOYER_PRIVATE_KEY;
// Seat wallets for tables played by scripts and bots on Sepolia, derived from the deployer key so nothing else
// needs storing. They hold only the gas the deployer sends them.
const seatKeys = key ? [1, 2, 3, 4].map((i) => keccak256(concat([key, toUtf8Bytes(`blockade-seat-${i}`)]))) : [];

const config: HardhatUserConfig = {
  solidity: { version: "0.8.28", settings: { evmVersion: "cancun", optimizer: { enabled: true, runs: 200 }, viaIR: true } },
  etherscan: { apiKey: process.env.ETHERSCAN_API_KEY ?? "" },
  sourcify: { enabled: false },
  networks: {
    // Sepolia's blocks hold 200M gas; match it so heavy actions are measured, not cut off
    hardhat: { blockGasLimit: 200_000_000 },
    sepolia: {
      url: process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com",
      chainId: 11155111,
      accounts: key ? [key, ...seatKeys] : [],
      // Sepolia's fees are near zero, but ethers defaults to a 1 gwei tip, which drains a test wallet fast.
      gasPrice: Number(process.env.SEPOLIA_GAS_PRICE_WEI ?? 20_000_000), // 0.02 gwei: Sepolia's base fee moves between a few wei and about 0.001 gwei
    },
  },
  mocha: { timeout: 3_600_000 },
};
export default config;
