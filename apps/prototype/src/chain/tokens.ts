// Confidential tokens on Sepolia: Salvage (earned at tables, spent at the Market) and test cUSDT (stakes at ante
// tables). Balances are encrypted; only the holder can read theirs.
import { type Address, type Hex, decodeEventLog, parseAbi } from 'viem';
import contracts from './contracts.json';
import { type ChainWallet, decrypt, publicClient, publicDecrypt, retry, sendTx } from './fhe';

const C: any = contracts;
export const ERC7984_ABI = C.salvage as any[];
export const SALVAGE = C.sepolia.contracts.Salvage.address as Address;
export const MARKET = C.sepolia.contracts.Market.address as Address;
export const MARKET_ABI = C.market as any[];
export const LOBBY = C.sepolia.contracts.Lobby.address as Address;
export const LOBBY_ABI = C.lobby as any[];
export const CUSDT = C.sepolia.stakeToken as Address;
export const CUSDT_DECIMALS = 6;
const WRAPPER_ABI = parseAbi(['function wrap(address to, uint256 amount)', 'function underlying() view returns (address)']);
const ERC20_ABI = parseAbi(['function mint(address to, uint256 amount)', 'function approve(address spender, uint256 amount) returns (bool)', 'function allowance(address owner, address spender) view returns (uint256)']);

/** The holder's own balance of a confidential token, decrypted for them alone. */
export async function balanceOf(w: ChainWallet, token: Address): Promise<bigint> {
  const h = (await publicClient.readContract({ address: token, abi: ERC7984_ABI, functionName: 'confidentialBalanceOf', args: [w.address] })) as Hex;
  if (/^0x0+$/.test(h)) return 0n;
  const [v] = await decrypt(w, token, [h]);
  return BigInt(v);
}

/** Let a contract move this holder's tokens (ERC-7984 operators expire; one year here). */
export async function ensureOperator(w: ChainWallet, token: Address, spender: Address) {
  const ok = (await publicClient.readContract({ address: token, abi: ERC7984_ABI, functionName: 'isOperator', args: [w.address, spender] })) as boolean;
  if (ok) return;
  const until = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
  await sendTx(w, token, ERC7984_ABI, 'setOperator', [spender, until]);
}

export async function encrypt64(w: ChainWallet, contract: Address, value: bigint) {
  const r = await w.sdk.encrypt({ values: [{ value, type: 'euint64' }] as any, contractAddress: contract, userAddress: w.address });
  return { handle: (r.encryptedValues as Hex[])[0], proof: r.inputProof as Hex };
}

/** Test cUSDT: mint the mock USDT under it, then wrap it into the confidential token. */
export async function faucetCusdt(w: ChainWallet, whole = 100n) {
  const amount = whole * 10n ** BigInt(CUSDT_DECIMALS);
  const usdt = (await publicClient.readContract({ address: CUSDT, abi: WRAPPER_ABI, functionName: 'underlying' })) as Address;
  await sendTx(w, usdt, ERC20_ABI as any, 'mint', [w.address, amount]);
  await sendTx(w, usdt, ERC20_ABI as any, 'approve', [CUSDT, amount]);
  await sendTx(w, CUSDT, WRAPPER_ABI as any, 'wrap', [w.address, amount]);
}

export const fmtUnits = (v: bigint, d: number) => {
  const s = v.toString().padStart(d + 1, '0');
  const whole = s.slice(0, -d) || '0';
  const frac = s.slice(-d).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
};

export function eventOf(abi: any[], rc: any, name: string): any {
  for (const l of rc.logs) {
    try {
      const d: any = decodeEventLog({ abi, data: l.data, topics: l.topics });
      if (d.eventName === name) return d.args;
    } catch {}
  }
  return null;
}

/** Relay a value the contract made public: decrypt it with the KMS and hand back what the contract checks. */
export async function opened(w: ChainWallet, handles: Hex[]) {
  return retry(() => publicDecrypt(w, handles), 40, 3000);
}
