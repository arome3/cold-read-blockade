import { createPublicClient, http, parseAbi } from 'viem'; import { sepolia } from 'viem/chains'; import fs from 'fs';
const p = createPublicClient({ chain: sepolia, transport: http('http://127.0.0.1:8545') });
const q = fs.readFileSync('process.argv[2]', 'utf8').trim();
const abi = parseAbi(['function verifyAndAttestOnChain(bytes rawQuote, uint32 n) payable returns (bool success, bytes output)']);
for (const n of [17, 18, 19, 20, 21]) {
  try { const r = await p.simulateContract({ address: '0x27188ABA3a26CBb806eF4C67de9b05D7d792EC10', abi, functionName: 'verifyAndAttestOnChain', args: [q, n], account: '0xFb89f61bB2CC3D0954BCBeE3676cfa1Df1Edd986', gas: 15_000_000n });
    const [ok, out] = r.result; console.log(n, ok, ok ? (out.length-2)/2 : Buffer.from(out.slice(2), 'hex').toString()); if (ok) fs.writeFileSync(''dcap-output.hex'', out);
  } catch (e) { console.log(n, 'ERR', String(e.shortMessage ?? e.message).slice(0, 200)); }
}
// FMSPC from the PCK cert extension is hard to parse here; print teeTcbSvn from the body
const b = Buffer.from(q.slice(2), 'hex'); console.log('version', b.readUInt16LE(0), 'teeType', b.readUInt32LE(4).toString(16), 'teeTcbSvn', b.subarray(48, 64).toString('hex'));
