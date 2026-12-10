// Checks a house bot release end to end, from public data only (plus a Phala Cloud API key to read the app's
// compose file, which the app publishes):
//  1. the compose file running on the machine is the one in this repo (apps/housebot/release/docker-compose.yml),
//     and its dstack compose hash is the one listed in the Arena's release record;
//  2. the bot code inside that compose file hashes to the policy hash in the release record;
//  3. the machine's measured boot log records that compose hash, and replaying the log gives the RTMR3 inside
//     the Intel-signed quote each seat registered with (read back from its transaction's calldata);
//  4. each house seat is attested on chain with that policy, from a machine whose measurement the release lists,
//     and the Arena labels it House.
// The Arena itself checked each seat's Intel TDX quote with Automata's DCAP verifier when the seat registered.
// Usage: node verify.mjs
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient } from '@phala/cloud';
import { createPublicClient, decodeFunctionData, http, keccak256 } from 'viem';
import { sepolia } from 'viem/chains';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const env = Object.fromEntries(
  fs.readFileSync(here('../../.env'), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const { getComposeHash } = await import(here('../../node_modules/@phala/cloud/node_modules/@phala/dstack-sdk/dist/get-compose-hash.mjs')).catch(() => import('@phala/dstack-sdk/get-compose-hash'));
const contracts = JSON.parse(fs.readFileSync(here('../prototype/src/chain/contracts.json'), 'utf8'));
const rel = JSON.parse(fs.readFileSync(here('./release/release.json'), 'utf8'));
const pub = createPublicClient({ chain: sepolia, transport: http(process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com') });
const ARENA = contracts.sepolia.contracts.Arena.address;
const read = (functionName, args = []) => pub.readContract({ address: ARENA, abi: contracts.arena, functionName, args });
let bad = 0;
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) bad++;
};

const phala = createClient({ apiKey: env.PHALA_CLOUD_API_KEY });
const live = await phala.getCvmComposeFile({ id: rel.app_id });
const local = fs.readFileSync(here('./release/docker-compose.yml'), 'utf8');
check(live.docker_compose_file === local, 'the machine runs the compose file in this repo');
const composeHash = getComposeHash(live);
check(composeHash === rel.compose_hash, `its compose hash is ${composeHash}`);
// the bundle rides gzipped (Phala caps the compose file at 200 KB); the policy hash is of the bundle itself
const packed = Buffer.from(/  bot:\n    content: (\S+)/.exec(local)[1], 'base64');
const bot = packed[0] === 0x1f && packed[1] === 0x8b ? zlib.gunzipSync(packed) : packed;
const policy = keccak256(bot);
check(policy === rel.policy_hash, `the bot code in it hashes to policy ${policy}`);

// the seats come from the Arena's roster (contract state, which public nodes keep), not from old logs
const n = Number(await read('rosterLength'));
const roster = await Promise.all(Array.from({ length: n }, (_, i) => read('roster', [BigInt(i)])));
const seats = [];
for (const a of roster) if ((await read('botOf', [a]))[0].policy === policy) seats.push(a);
// each seat's registration is recent (attestations last a week), so its log is found in a short window back
const REGISTERED = contracts.arena.find((e) => e.name === 'Registered');
async function registration(bot, since) {
  const head = await pub.getBlockNumber();
  const back = BigInt(Math.ceil((Date.now() / 1000 - since) / 12) + 600);
  for (let to = head; to > head - back - 10_000n; to -= 9_000n) {
    const logs = await pub.getLogs({ address: ARENA, event: REGISTERED, args: { bot }, fromBlock: to - 9_000n, toBlock: to }).catch(() => []);
    const hit = logs.filter((l) => l.args.policy === policy).at(-1);
    if (hit) return hit;
  }
  return null;
}
check(seats.length > 0, `${seats.length} seat(s) registered with this policy`);
// the machine's measured boot log: RTMR3 is extended with each event, among them the compose hash it launched
const att = await phala.getCvmAttestation({ id: rel.app_id });
const events = (typeof att.tcb_info?.event_log === 'string' ? JSON.parse(att.tcb_info.event_log) : att.tcb_info?.event_log ?? []).filter((e) => e.imr === 3);
let rtmr3 = Buffer.alloc(48);
for (const e of events) rtmr3 = crypto.createHash('sha384').update(Buffer.concat([rtmr3, Buffer.from(e.digest, 'hex')])).digest();
check(events.some((e) => e.event === 'compose-hash' && e.event_payload === composeHash), 'the boot log records this compose hash');

for (const s of seats) {
  // the quote the seat registered with is in its transaction's calldata; Intel signed its RTMR3
  const reg = await registration(s, Number((await read('botOf', [s]))[0].since));
  if (!reg) {
    check(false, `found the registration of ${s} on chain`);
    continue;
  }
  const tx = await pub.getTransaction({ hash: reg.transactionHash });
  const quote = Buffer.from(decodeFunctionData({ abi: contracts.arena, data: tx.input }).args[0].slice(2), 'hex');
  check(quote.subarray(48 + 472, 48 + 520).equals(rtmr3), `the quote ${s} registered with has the RTMR3 that replaying the boot log gives`);
  const [b, now] = await read('botOf', [s]);
  const r = await read('releases', [b.measurement]);
  check(b.policy === policy, `${b.name} ${s}: policy matches`);
  check(r[0] && r[1] === `0x${composeHash}` && r[2] === policy, `${b.name}: its machine measurement ${b.measurement.slice(0, 18)}… is listed for this compose hash`);
  check(Number(now) === 4, `${b.name}: the Arena labels it House (TCB status ${b.tcbStatus}, attested until ${new Date(Number(b.expires) * 1000).toISOString()})`);
}
console.log(bad ? `\n${bad} check(s) failed` : '\nall checks passed');
process.exit(bad ? 1 : 0);
