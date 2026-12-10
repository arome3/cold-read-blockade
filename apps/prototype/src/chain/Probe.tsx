// Developer check (?probe): opens a table, joins with encrypted cells and reads them back, all from the browser.
// The key comes from the URL fragment and is never stored.
import { useEffect, useState } from 'react';
import { type Address, type Hex, decodeEventLog } from 'viem';
import { FACTORY, FACTORY_ABI, TABLE_ABI, decrypt, encrypt8, localWallet, publicClient, sendTx } from './fhe';

const settings = { seats: 2, openingMin: 2, strikes: 2, maxRounds: 0, heatLimit: 3, coves: 0, reefs: 0, pingsPerSeat: 1, signalsPerSeat: 0, whispersPerSeat: 0, movement: true, crew: false, seizeOnLoss: true, sides: false, orders: false, verdictTimeout: 1800, sideWindow: 120, timeBank: 600, timeIncrement: 15 };
const mods = [0, 1, 2, 3].map(() => ({ freeExtraMove: false, pingEveryRound: false, extraPings: 0 }));

export function Probe() {
  const [log, setLog] = useState<string[]>([]);
  useEffect(() => {
    const add = (m: string) => setLog((l) => [...l, `${new Date().toISOString().slice(11, 19)} ${m}`]);
    (async () => {
      const key = new URLSearchParams(location.hash.slice(1)).get('key') as Hex;
      const w = localWallet(key);
      add(`wallet ${w.address}`);
      const rc = await sendTx(w, FACTORY, FACTORY_ABI, 'createTable', [settings, mods]);
      const ev = rc.logs.map((l: any) => { try { return decodeEventLog({ abi: FACTORY_ABI, data: l.data, topics: l.topics }); } catch { return null; } }).find((e: any) => e?.eventName === 'TableCreated') as any;
      const table = ev.args.table as Address;
      add(`table ${table}`);
      const t0 = Date.now();
      const e = await encrypt8(w, table, [5, 6, 9, 15, 0, 1, 2, 3]);
      add(`encrypted 8 values in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      await sendTx(w, table, TABLE_ABI, 'join', [0, [0, 0, 1, 3], [0, 0, 0, 0], e.handles.slice(0, 8), e.proof]);
      add('joined');
      const h = (await publicClient.readContract({ address: table, abi: TABLE_ABI, functionName: 'boatHandles', args: [0, 2] })) as Hex[];
      const t1 = Date.now();
      const [cell, state, hull] = await decrypt(w, table, [h[0], h[1], h[2]]);
      add(`decrypted boat 3 in ${((Date.now() - t1) / 1000).toFixed(1)} s: cell ${cell}, state ${state}, hull ${hull}`);
      add(cell === 9 && hull === 2 ? 'PROBE OK' : 'PROBE MISMATCH');
    })().catch((err) => add(`PROBE ERROR ${String(err?.shortMessage ?? err?.message ?? err)}`));
  }, []);
  return <pre id="probe" style={{ padding: 16, whiteSpace: 'pre-wrap' }}>{log.join('\n')}</pre>;
}
