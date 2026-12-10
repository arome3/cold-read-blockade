import fs from 'fs';
import { createClient, encryptEnvVars } from '@phala/cloud';
import { keccak256, toHex, concat } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
const env = Object.fromEntries(fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const key = keccak256(concat([env.DEPLOYER_PRIVATE_KEY, toHex('blockade-house-probe')]));
console.log('probe address', privateKeyToAccount(key).address);
const script = Buffer.from(fs.readFileSync(new URL('./probe.mjs', import.meta.url))).toString('base64');
const compose = `services:
  probe:
    image: node:22-alpine
    volumes:
      - /var/run/dstack.sock:/var/run/dstack.sock
    environment:
      - PROBE_KEY=\${PROBE_KEY}
      - SCRIPT_B64=${script}
    command: ["sh", "-c", "mkdir -p /app && cd /app && npm i --silent viem@2.38.0 && echo $$SCRIPT_B64 | base64 -d > /app/probe.mjs && node /app/probe.mjs"]
    restart: "no"
`;
const c = createClient({ apiKey: env.PHALA_CLOUD_API_KEY });
const p = await c.provisionCvm({ name: 'blockade-probe', instance_type: 'tdx.small', compose_file: { docker_compose_file: compose, allowed_envs: ['PROBE_KEY'], kms_enabled: true, public_logs: true, public_sysinfo: true, public_tcbinfo: true, gateway_enabled: true } });
console.log('provisioned', JSON.stringify(p).slice(0, 800));
const encrypted_env = await encryptEnvVars([{ key: 'PROBE_KEY', value: key }], p.app_env_encrypt_pubkey);
const r = await c.commitCvmProvision({ app_id: p.app_id, compose_hash: p.compose_hash, encrypted_env, env_keys: ['PROBE_KEY'], token: p.token });
console.log('committed', JSON.stringify(r).slice(0, 800));
