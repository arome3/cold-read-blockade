// Summons two house bots (trust >= House) to a table. Usage: node tools/phala/summon.cjs <table>
const { createPublicClient, createWalletClient, http } = require('viem'); const { sepolia } = require('viem/chains'); const { privateKeyToAccount } = require('viem/accounts');
const c = require('../../apps/prototype/src/chain/contracts.json');
const account = privateKeyToAccount(process.env.DEPLOYER_PRIVATE_KEY);
const p = createPublicClient({ chain: sepolia, transport: http('http://127.0.0.1:8545') });
const w = createWalletClient({ account, chain: sepolia, transport: http('http://127.0.0.1:8545') });
(async () => { const h = await w.writeContract({ address: c.sepolia.contracts.Arena.address, abi: c.arena, functionName: 'summon', args: [process.argv[2], 2, 4], gasPrice: 200000n }); console.log((await p.waitForTransactionReceipt({ hash: h })).status); })();
