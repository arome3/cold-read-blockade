// The browser's link to Sepolia and the Zama Protocol: one wallet per seat (the player's, or a local key for
// a bot seat), each with its own Zama SDK for encryption and decryption.
import { ZamaSDK } from '@zama-fhe/sdk';
import { sepolia as sepoliaFhe } from '@zama-fhe/sdk/chains';
import { createConfig } from '@zama-fhe/sdk/viem';
import { web } from '@zama-fhe/sdk/web';
import { type Address, type Hex, createPublicClient, createWalletClient, custom, encodeFunctionData, http, parseGwei } from 'viem';
import { createBundlerClient, createPaymasterClient, toSimple7702SmartAccount } from 'viem/account-abstraction';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
import contracts from './contracts.json';

export const TABLE_ABI = contracts.table as any[];
export const FACTORY_ABI = contracts.factory as any[];
export const FACTORY = contracts.sepolia.contracts.TableFactory.address as Address;
export const LOBBY_ABI = (contracts as any).lobby as any[];
export const LOBBY = (contracts.sepolia.contracts as any).Lobby.address as Address;
export const SALVAGE_ABI = (contracts as any).salvage as any[];
export const SALVAGE = (contracts.sepolia.contracts as any).Salvage.address as Address;
export const ARENA_ABI = ((contracts as any).arena ?? []) as any[];
export const ARENA = (contracts.sepolia.contracts as any).Arena?.address as Address;
export const RPC = (import.meta as any).env?.VITE_SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com';
/** The floor price: Sepolia's base fee is often a few wei. */
export const GAS_PRICE = parseGwei('0.0002');
/** Twice the current base fee (it moves between a few wei and about 0.001 gwei), never under the floor. */
export async function gasPrice() {
  const b = await publicClient.getBlock({ blockTag: 'latest' });
  const p = (b.baseFeePerGas ?? 0n) * 2n + 100_000n;
  return p > GAS_PRICE ? p : GAS_PRICE;
}

// reads made together go out as one multicall
export const publicClient = createPublicClient({ chain: sepolia, transport: http(RPC), batch: { multicall: true } });

export interface ChainWallet {
  address: Address;
  wallet: ReturnType<typeof createWalletClient>;
  sdk: ZamaSDK;
  /** Gas-free sending: a user operation for this key's own address (EIP-7702), paid by the paymaster. */
  sponsored?: (to: Address, data: Hex) => Promise<any>;
}

/** Pimlico on Sepolia: bundler and paymaster. The key is baked in at build time; restrict it to this site's
 *  origin and a sponsorship policy in the Pimlico dashboard before publishing. */
const PIMLICO_KEY = (import.meta as any).env?.VITE_PIMLICO_API_KEY as string | undefined;
export const SPONSORED = !!PIMLICO_KEY;

function sdkFor(walletClient: any): ZamaSDK {
  const chain = { ...sepoliaFhe, network: RPC } as const;
  const config = createConfig({ chains: [chain], publicClient: publicClient as any, walletClient, relayers: { [chain.id]: web() } } as any);
  return new ZamaSDK(config);
}

/** A seat wallet from a private key (bot seats, and tests). */
export function localWallet(key: Hex): ChainWallet {
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({ account, chain: sepolia, transport: http(RPC) });
  return { address: account.address, wallet, sdk: sdkFor(wallet) };
}

/** A key that never needs ETH: EIP-7702 gives its own address smart-account code, so the paymaster can pay
 *  its gas while it still signs like an ordinary wallet (which Zama's decryption requires). */
export async function sponsoredWallet(key: Hex): Promise<ChainWallet> {
  const base = localWallet(key);
  if (!PIMLICO_KEY) return base;
  const owner = privateKeyToAccount(key);
  const url = `https://api.pimlico.io/v2/sepolia/rpc?apikey=${PIMLICO_KEY}`;
  const account = await toSimple7702SmartAccount({ client: publicClient as any, owner });
  const bundler = createBundlerClient({
    account,
    client: publicClient as any,
    transport: http(url),
    paymaster: createPaymasterClient({ transport: http(url) }),
    userOperation: {
      estimateFeesPerGas: async () => {
        const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'pimlico_getUserOperationGasPrice', params: [] }) });
        const g = (await r.json()).result.fast;
        return { maxFeePerGas: BigInt(g.maxFeePerGas), maxPriorityFeePerGas: BigInt(g.maxPriorityFeePerGas) };
      },
    },
  });
  let delegated = (await publicClient.getCode({ address: owner.address }))?.startsWith('0xef0100') ?? false;
  const sponsored = async (to: Address, data: Hex) => {
    const authorization = delegated ? undefined : await owner.signAuthorization({ chainId: sepolia.id, contractAddress: account.authorization.address, nonce: await publicClient.getTransactionCount({ address: owner.address }) });
    // the bundler estimates (an empty account fails an ordinary estimate); encrypted work gets 30% headroom
    const calls = [{ to, data }];
    const prep: any = await bundler.prepareUserOperation({ calls, authorization } as any);
    const hash = await bundler.sendUserOperation({
      calls,
      authorization,
      callGasLimit: (prep.callGasLimit * 13n) / 10n,
      verificationGasLimit: prep.verificationGasLimit,
      preVerificationGas: prep.preVerificationGas,
    } as any);
    const r = await bundler.waitForUserOperationReceipt({ hash });
    delegated = true;
    if (!r.success) throw new Error(`user operation reverted (${r.receipt.transactionHash})`);
    return r.receipt;
  };
  return { ...base, sponsored };
}

/** The player's own wallet, from an injected provider such as MetaMask. */
export async function injectedWallet(): Promise<ChainWallet> {
  const eth = (window as any).ethereum;
  if (!eth) throw new Error('No wallet found in this browser');
  const [address] = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0xaa36a7' }] });
  } catch {}
  const wallet = createWalletClient({ account: address, chain: sepolia, transport: custom(eth) });
  return { address, wallet, sdk: sdkFor(wallet) };
}

/** Where the current transaction is: the table screen turns the wait into a visible pipeline. */
export type TxStage = { stage: 'seal' | 'sealed' | 'send' | 'mined'; block?: bigint; hash?: string };
export const txStages = new EventTarget();
const stage = (d: TxStage) => txStages.dispatchEvent(new CustomEvent('stage', { detail: d }));

export async function encrypt8(w: ChainWallet, contract: Address, values: number[]) {
  stage({ stage: 'seal' });
  const r = await w.sdk.encrypt({ values: values.map((v) => ({ value: BigInt(v), type: 'euint8' })) as any, contractAddress: contract, userAddress: w.address });
  stage({ stage: 'sealed' });
  return { handles: r.encryptedValues as Hex[], proof: r.inputProof as Hex };
}

/** Decrypt values this wallet may read, in one request. */
export async function decrypt(w: ChainWallet, contract: Address, handles: Hex[]): Promise<number[]> {
  const live = handles.filter((h) => !/^0x0+$/.test(h));
  if (!live.length) return handles.map(() => 0);
  const out: any = await retry(() => w.sdk.decryption.decryptValues(live.map((h) => ({ encryptedValue: h, contractAddress: contract })) as any));
  return handles.map((h) => (/^0x0+$/.test(h) ? 0 : Number(out[h] === true ? 1 : out[h] === false ? 0 : out[h])));
}

export async function publicDecrypt(w: ChainWallet, handles: Hex[]) {
  return retry(() => w.sdk.decryption.decryptPublicValues(handles as any)) as Promise<{ clearValues: Record<string, any>; abiEncodedClearValues: Hex; decryptionProof: Hex }>;
}

export async function retry<T>(f: () => Promise<T>, tries = 40, ms = 3000): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i + 1 >= tries) throw e;
      await new Promise((r) => setTimeout(r, ms));
    }
  }
}

/** Send a transaction and wait for it. Estimates can be tight for encrypted work, so 30% headroom is added;
 *  a lagging node's rejected estimate is retried; a reverted receipt is an error. */
export async function sendTx(w: ChainWallet, address: Address, abi: any[], functionName: string, args: any[]) {
  const account = w.wallet.account ?? (w.address as any);
  for (let i = 0; ; i++) {
    try {
      // simulate without a gas price: some RPCs simulate with a huge default gas limit and fail the balance check
      const { request } = await publicClient.simulateContract({ account, address, abi, functionName, args } as any);
      stage({ stage: 'send' });
      if (w.sponsored) {
        const rc = await w.sponsored(address, encodeFunctionData({ abi, functionName, args } as any));
        stage({ stage: 'mined', block: rc?.blockNumber, hash: rc?.transactionHash });
        return rc;
      }
      const est = await publicClient.estimateContractGas({ account, address, abi, functionName, args } as any);
      const hash = await w.wallet.writeContract({ ...(request as any), gas: (est * 13n) / 10n, gasPrice: await gasPrice() });
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      if (receipt.status !== 'success') throw new Error(`${functionName} reverted on chain (${hash})`);
      stage({ stage: 'mined', block: receipt.blockNumber, hash });
      return receipt;
    } catch (e: any) {
      // a load-balanced node can trail by a minute: give a stale simulation time to catch up
      if (i >= 9 || !/revert|estimate/i.test(String(e?.shortMessage ?? e?.message))) throw e;
      await new Promise((r) => setTimeout(r, 6000));
    }
  }
}
