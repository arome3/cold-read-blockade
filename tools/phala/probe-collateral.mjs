// Fetches Intel's TDX TCB info for this platform's FMSPC and posts the raw responses on Sepolia (tx data to self).
import { createWalletClient, createPublicClient, http as viemHttp, toHex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
const account = privateKeyToAccount(process.env.PROBE_KEY);
const RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const w = createWalletClient({ account, chain: sepolia, transport: viemHttp(RPC) });
const p = createPublicClient({ chain: sepolia, transport: viemHttp(RPC) });
const base = 'https://api.trustedservices.intel.com/tdx/certification/v4';
const urls = [`${base}/tcb?fmspc=20a06f000000&tcbEvaluationDataNumber=20`, `${base}/tcb?fmspc=20a06f000000`, `${base}/qe/identity?tcbEvaluationDataNumber=20`, `https://api.trustedservices.intel.com/sgx/certification/v4/tcbevaluationdatanumbers`];
for (const u of urls) {
  let body;
  try { const r = await fetch(u); body = JSON.stringify({ u, status: r.status, issuerChain: r.headers.get('tcb-info-issuer-chain') ?? r.headers.get('sgx-enclave-identity-issuer-chain') ?? r.headers.get('tcb-evaluation-data-numbers-issuer-chain'), body: await r.text() }); }
  catch (e) { body = JSON.stringify({ u, error: String(e) }); }
  console.log(u, body.length);
  const h = await w.sendTransaction({ to: account.address, data: toHex(body), gasPrice: 200000n, gas: 2_500_000n });
  await p.waitForTransactionReceipt({ hash: h });
  console.log('posted', h);
}
setInterval(() => {}, 1 << 30);
