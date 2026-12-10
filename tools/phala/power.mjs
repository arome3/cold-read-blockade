// Stops or starts the house bot machine (stopped keeps the app id, so the seat keys stay the same).
// Usage: node tools/phala/power.mjs stop|start
import fs from 'fs'; import { createClient } from '@phala/cloud';
const env = Object.fromEntries(fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const rel = JSON.parse(fs.readFileSync(new URL('../../apps/housebot/release/release.json', import.meta.url), 'utf8'));
const c = createClient({ apiKey: env.PHALA_CLOUD_API_KEY });
const cmd = process.argv[2];
if (cmd !== 'start' && cmd !== 'stop') {
  console.error('Usage: node tools/phala/power.mjs stop|start');
  process.exit(1);
}
const r = await (cmd === 'start' ? c.startCvm({ id: rel.app_id }) : c.stopCvm({ id: rel.app_id }));
console.log(r.status ?? r);
