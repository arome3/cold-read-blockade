// Spike: a brand-new key with no ETH plays through EIP-7702 + Pimlico's paymaster, and can still
// encrypt and user-decrypt with the Zama SDK. Run from apps/prototype (for its node_modules):
//   node ../../tools/spikes/aa7702.mjs
import fs from 'fs';
import { createPublicClient, http, encodeFunctionData, decodeEventLog } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import { createBundlerClient, createPaymasterClient, toSimple7702SmartAccount } from 'viem/account-abstraction';
import { ZamaSDK } from '@zama-fhe/sdk';
import { node } from '@zama-fhe/sdk/node';
import { createConfig } from '@zama-fhe/sdk/viem';
import { sepolia as sepoliaFhe } from '@zama-fhe/sdk/chains';
import { createWalletClient } from 'viem';

const env = Object.fromEntries(fs.readFileSync('../../.env', 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const c = JSON.parse(fs.readFileSync('src/chain/contracts.json', 'utf8'));
const rpc = 'https://ethereum-sepolia-rpc.publicnode.com';
const pim = `https://api.pimlico.io/v2/sepolia/rpc?apikey=${env.PIMLICO_API_KEY}`;
const t0 = Date.now();
const say = (m) => console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}`);

const publicClient = createPublicClient({ chain: sepolia, transport: http(rpc) });
const owner = privateKeyToAccount(generatePrivateKey());
say(`fresh key ${owner.address}, balance ${await publicClient.getBalance({ address: owner.address })}`);
const account = await toSimple7702SmartAccount({ client: publicClient, owner });
const paymaster = createPaymasterClient({ transport: http(pim) });
const bundler = createBundlerClient({
  account, client: publicClient, transport: http(pim), paymaster,
  userOperation: { estimateFeesPerGas: async () => (await (await fetch(pim, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'pimlico_getUserOperationGasPrice', params: [] }) })).json()).result.fast },
});
const authorization = await owner.signAuthorization({ chainId: sepolia.id, contractAddress: account.authorization.address, nonce: await publicClient.getTransactionCount({ address: owner.address }) });

const settings = { seats: 2, openingMin: 2, strikes: 2, maxRounds: 0, heatLimit: 3, coves: 0, reefs: 0, pingsPerSeat: 1, signalsPerSeat: 0, whispersPerSeat: 0, movement: true, crew: false, seizeOnLoss: true, sides: false, orders: false, verdictTimeout: 1800, sideWindow: 90, timeBank: 1800, timeIncrement: 30 };
const mods = [0, 1, 2, 3].map(() => ({ freeExtraMove: false, pingEveryRound: false, extraPings: 0 }));
let hash = await bundler.sendUserOperation({ calls: [{ to: c.sepolia.contracts.TableFactory.address, data: encodeFunctionData({ abi: c.factory, functionName: 'createTable', args: [settings, mods] }) }], authorization });
let r = await bundler.waitForUserOperationReceipt({ hash });
const ev = r.logs.map((l) => { try { return decodeEventLog({ abi: c.factory, data: l.data, topics: l.topics }); } catch { return null; } }).find((e) => e?.eventName === 'TableCreated');
const table = ev.args.table;
say(`sponsored createTable via 7702: ${r.success}, table ${table}, msg.sender seen as ${ev.args.by}`);

// Zama SDK with the same key: msg.sender is the EOA address itself
const wallet = createWalletClient({ account: owner, chain: sepolia, transport: http(rpc) });
const chain = { ...sepoliaFhe, network: rpc };
const sdk = new ZamaSDK(createConfig({ chains: [chain], publicClient, walletClient: wallet, relayers: { [chain.id]: node() } }));
const e = await sdk.encrypt({ values: [9, 6, 5, 15, 0, 1, 2, 3].map((v) => ({ value: BigInt(v), type: 'euint8' })), contractAddress: table, userAddress: owner.address });
say('encrypted');
hash = await bundler.sendUserOperation({ calls: [{ to: table, data: encodeFunctionData({ abi: c.table, functionName: 'join', args: [0, [0, 0, 1, 3], [0, 0, 0, 0], e.encryptedValues.slice(0, 8), e.inputProof] }) }] });
r = await bundler.waitForUserOperationReceipt({ hash });
say(`sponsored join: ${r.success}, gas ${r.actualGasUsed}`);
const h = await publicClient.readContract({ address: table, abi: c.table, functionName: 'boatHandles', args: [0, 0] });
const out = await sdk.decryption.decryptValues([{ encryptedValue: h[0], contractAddress: table }]);
say(`user-decrypted boat 1 cell: ${out[h[0]]} (want 9)`);
say(`ETH spent by the player: ${await publicClient.getBalance({ address: owner.address })}`);
