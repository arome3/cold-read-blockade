// Reads a Phala CVM's logs. Usage: node tools/phala/logs.mjs <app_id> [tail] [serial]
import fs from 'fs'; import { createClient, fetchContainerLogs, fetchCvmChannelLogs, getCvmLogEndpoint } from '@phala/cloud';
const env = Object.fromEntries(fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const c = createClient({ apiKey: env.PHALA_CLOUD_API_KEY });
const id = process.argv[2];
try { console.log('endpoint', (await getCvmLogEndpoint(c, id, 'stdout')).slice(0, 120)); } catch (e) { console.log('ep ERR', String(e.message).slice(0, 200)); }
try { console.log((await fetchContainerLogs(c, id, { tail: Number(process.argv[3] ?? 40) })).slice(-4000)); } catch (e) { console.log('container ERR', String(e.message).slice(0, 300)); }
if (process.argv[4]) try { console.log((await fetchCvmChannelLogs(c, id, 'serial', { tail: 40 })).slice(-3000)); } catch (e) { console.log('serial ERR', String(e.message).slice(0, 300)); }
