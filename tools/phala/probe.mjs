// Runs inside a Phala TDX CVM: gets a TDX quote binding this key's address, and posts it on Sepolia as the
// data of a transaction to itself, so the quote can be read back and tried against Automata's DCAP verifier.
import http from 'node:http';
import { createWalletClient, createPublicClient, http as viemHttp, pad } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';
const rpc = (path, body) => new Promise((res, rej) => {
  const r = http.request({ socketPath: '/var/run/dstack.sock', path, method: 'POST', headers: { 'content-type': 'application/json' } }, (s) => { let d = ''; s.on('data', (c) => (d += c)); s.on('end', () => res(JSON.parse(d))); });
  r.on('error', rej); r.end(JSON.stringify(body));
});
const account = privateKeyToAccount(process.env.PROBE_KEY);
const info = await rpc('/Info', {});
console.log('info', JSON.stringify(info).slice(0, 2000));
const q = await rpc('/GetQuote', { report_data: pad(account.address, { size: 64, dir: 'left' }).slice(2) });
console.log('quote bytes', q.quote.length / 2);
const RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
const w = createWalletClient({ account, chain: sepolia, transport: viemHttp(RPC) });
const p = createPublicClient({ chain: sepolia, transport: viemHttp(RPC) });
const h = await w.sendTransaction({ to: account.address, data: '0x' + q.quote.replace(/^0x/, ''), gasPrice: 200000n, gas: 400000n });
console.log('quote tx', h);
await p.waitForTransactionReceipt({ hash: h });
const h2 = await w.sendTransaction({ to: account.address, data: '0x' + Buffer.from(JSON.stringify({ info, event_log: q.event_log })).toString('hex'), gasPrice: 200000n, gas: 3000000n });
console.log('info tx', h2);
setInterval(() => {}, 1 << 30);
