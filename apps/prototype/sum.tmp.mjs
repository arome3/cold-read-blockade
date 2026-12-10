import fs from 'fs'; import { decodeEventLog } from 'viem';
const C = JSON.parse(fs.readFileSync('src/chain/contracts.json','utf8'));
const d = JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
for (const l of d.logs) { try { const e = decodeEventLog({abi:C.table,data:l.data,topics:l.topics}); if(/^Verdict$|Out|Ended|Joined/.test(e.eventName)) console.log(e.eventName, JSON.stringify(e.args,(k,v)=>typeof v==='bigint'?Number(v):v).slice(0,140)); } catch {} }
