// Deploys the house bot to a Phala Cloud TDX machine.
// The compose file carries everything the bot runs: the bundle (dist/housebot.mjs, gzipped to fit Phala's 200 KB cap) and a lockfile that pins
// every npm package by hash, so the compose hash, which the machine's launch config (MRCONFIGID) commits to,
// covers all of the bot's code. The paymaster key is the only secret and goes in encrypted, readable only
// inside the machine.
// Usage: node release.mjs [name] [--update]       (PHALA_CLOUD_API_KEY and PIMLICO_API_KEY from the repo's .env)
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createClient, encryptEnvVars } from '@phala/cloud';
import { keccak256 } from 'viem';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const env = Object.fromEntries(
  fs.readFileSync(here('../../.env'), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);
const name = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'blockade-house';
const b64 = (p) => fs.readFileSync(here(p)).toString('base64');
const bundle = fs.readFileSync(here('./dist/housebot.mjs'));

export function composeFile() {
  return `# Cold Read: Blockade house bots. Built by apps/housebot/release.mjs; see apps/housebot/README.md.
services:
  housebot:
    image: node:22.12.0-alpine3.21
    restart: always
    volumes:
      - /var/run/dstack.sock:/var/run/dstack.sock
    ports:
      - "8080:8080"
    environment:
      - PIMLICO_API_KEY=\${PIMLICO_API_KEY}
      - HOUSE_SEATS=3
      - HOUSE_POLICIES=colonel,fence,clerk
      - LADDER_RATER=1
      # changes with the bundle, so an update recreates the container instead of restarting it with old configs
      - BUNDLE_SHA256=${crypto.createHash('sha256').update(bundle).digest('hex')}
    configs:
      - source: package
        target: /src/package.json.b64
      - source: lock
        target: /src/package-lock.json.b64
      - source: bot
        target: /src/housebot.mjs.gz.b64
    command: ["sh", "-c", "mkdir -p /app && cd /app && for f in package.json package-lock.json; do base64 -d /src/$$f.b64 > $$f; done && base64 -d /src/housebot.mjs.gz.b64 | gunzip > housebot.mjs && npm ci --omit=dev --ignore-scripts --no-audit --no-fund && exec node housebot.mjs"]
configs:
  package:
    content: ${b64('./image/package.json')}
  lock:
    content: ${b64('./image/package-lock.json')}
  bot:
    content: ${zlib.gzipSync(bundle, { level: 9 }).toString('base64')}
`;
}

async function main() {
  const compose = composeFile();
  fs.mkdirSync(here('./release'), { recursive: true });
  fs.writeFileSync(here('./release/docker-compose.yml'), compose);
  const policy = keccak256(bundle);
  const c = createClient({ apiKey: env.PHALA_CLOUD_API_KEY });
  if (process.argv.includes('--update')) return update(c, compose, policy);
  const p = await c.provisionCvm({
    name,
    instance_type: 'tdx.small',
    compose_file: { docker_compose_file: compose, allowed_envs: ['PIMLICO_API_KEY'], kms_enabled: true, gateway_enabled: true, public_logs: true, public_sysinfo: true, public_tcbinfo: true },
  });
  const encrypted_env = await encryptEnvVars([{ key: 'PIMLICO_API_KEY', value: env.PIMLICO_API_KEY }], p.app_env_encrypt_pubkey);
  const r = await c.commitCvmProvision({ app_id: p.app_id, compose_hash: p.compose_hash, encrypted_env, env_keys: ['PIMLICO_API_KEY'], token: p.token });
  const out = {
    name,
    app_id: p.app_id,
    compose_hash: p.compose_hash,
    policy_hash: policy,
    bundle_sha256: crypto.createHash('sha256').update(bundle).digest('hex'),
    vm_uuid: r.vm_uuid,
    node: r.teepod?.name,
    at: new Date().toISOString(),
  };
  fs.writeFileSync(here('./release/release.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}
/** A new release on the same app: the app id, and so the seat keys the machine derives, stay the same. */
async function update(c, compose, policy) {
  const prev = JSON.parse(fs.readFileSync(here('./release/release.json'), 'utf8'));
  const cur = await c.getCvmComposeFile({ id: prev.app_id });
  const app_compose = { ...cur, docker_compose_file: compose };
  const p = await c.provisionCvmComposeFileUpdate({ id: prev.app_id, app_compose });
  const r = await c.commitCvmComposeFileUpdate({ id: prev.app_id, compose_hash: p.compose_hash });
  // the new compose takes effect on the next boot
  await new Promise((ok) => setTimeout(ok, 5000));
  await c.restartCvm({ id: prev.app_id }).catch((e) => console.log('restart:', e.message));
  const out = { ...prev, compose_hash: p.compose_hash, policy_hash: policy, bundle_sha256: crypto.createHash('sha256').update(bundle).digest('hex'), at: new Date().toISOString() };
  fs.writeFileSync(here('./release/release.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ ...out, commit: String(JSON.stringify(r)).slice(0, 200) }, null, 2));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
