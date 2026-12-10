import { CHAIN_CLASSES, ORDERS, type Table, tableFromChain } from '@blockade/engine';
import { useState } from 'react';
import type { Address, Hex } from 'viem';
import Chart from '../Chart';
import { TABLE_ABI, publicClient, publicDecrypt, sendTx, sponsoredWallet } from './fhe';
import { type SeatClient, playerKey } from './game';

type Snap = Awaited<ReturnType<SeatClient['snapshot']>>;
const ZERO = /^0x0+$/;
const read = (t: Address, functionName: string, args: any[] = []) => publicClient.readContract({ address: t, abi: TABLE_ABI, functionName, args } as any) as Promise<any>;

/** After a table ends anyone may open all of its secrets (revealSecrets, revealMoves). This reads them back
 *  through Zama's public decryption and draws the strait as it really was: where every boat started and ended,
 *  what class each one was, and where the coves and reefs lay. */
export function FogLift({ table, snap, names }: { table: Address; snap: Snap; names: string[] }) {
  const [state, setState] = useState<'idle' | 'opening' | 'reading' | 'done'>('idle');
  const [error, setError] = useState('');
  const [boards, setBoards] = useState<{ start: Table; end: Table; orders: string[] } | null>(null);

  const lift = async () => {
    setError('');
    try {
      const w = await sponsoredWallet(playerKey());
      const s: any = await read(table, 'settings');
      const n = Number(s.seats);
      const place = await Promise.all(Array.from({ length: n * 4 }, (_, i) => read(table, 'placementHandles', [Math.floor(i / 4), i % 4])));
      const boat = await Promise.all(Array.from({ length: n * 4 }, (_, i) => read(table, 'boatHandles', [Math.floor(i / 4), i % 4])));
      const [coves, reefs] = await read(table, 'hazardHandles');
      const seatH = await Promise.all(Array.from({ length: n }, (_, i) => read(table, 'seatHandles', [i])));
      const handles: Hex[] = [
        ...place.flatMap((p: any) => [p[0], p[1]]),
        ...boat.map((b: any) => b[0]),
        ...[...coves].slice(0, Number(s.coves)),
        ...[...reefs].slice(0, Number(s.reefs)),
        ...seatH.flatMap((h: any) => [h[1], h[2]]), // finds, order kind
      ].filter((h: Hex) => !ZERO.test(h));
      const clear: Record<string, bigint> = {};
      const decryptAll = async () => {
        for (let i = 0; i < handles.length; i += 20) Object.assign(clear, (await publicDecrypt(w, handles.slice(i, i + 20))).clearValues);
      };
      setState('reading');
      // already opened by someone? one quick try, then open it ourselves
      const opened = await Promise.race([
        w.sdk.decryption.decryptPublicValues(handles.slice(0, 1) as any).then(() => true).catch(() => false),
        new Promise<boolean>((r) => setTimeout(() => r(false), 12_000)),
      ]);
      if (!opened) {
        setState('opening');
        await sendTx(w, table, TABLE_ABI, 'revealSecrets', []);
        const m = Number(await read(table, 'moveLogLength'));
        if (m) await sendTx(w, table, TABLE_ABI, 'revealMoves', [0n, BigInt(m)]);
        setState('reading');
      }
      await decryptAll();
      const v = (h: Hex) => Number(clear[h.toLowerCase()] ?? clear[h] ?? 0);
      const build = (cellOf: (seat: number, b: number) => number): Table => {
        const t = tableFromChain({ ...snap, own: { seat: -1, cells: [0, 0, 0, 0], states: [0, 0, 0, 0], assignment: [0, 1, 2, 3], pings: [] } } as any);
        t.seats.forEach((seat, i) =>
          seat.boats.forEach((b, k) => {
            const assign = v(place[i * 4 + k][1]);
            b.cls = CHAIN_CLASSES[snap.seats[i].fleet[assign]] ?? b.cls;
            const c = cellOf(i, k);
            b.pos = { r: c >> 2, c: c & 3 };
          }),
        );
        t.coves = [...coves].slice(0, Number(s.coves)).map((h: Hex) => ({ pos: { r: v(h) >> 2, c: v(h) & 3 }, claimed: false }));
        t.reefs = [...reefs].slice(0, Number(s.reefs)).map((h: Hex) => ({ r: v(h) >> 2, c: v(h) & 3 }));
        return t;
      };
      const start = build((i, k) => v(place[i * 4 + k][0]));
      start.seats.forEach((seat) => seat.boats.forEach((b) => (b.alive = true)));
      const end = build((i, k) => v(boat[i * 4 + k][0]));
      const orders = seatH.map((h: any, i: number) => `${names[i] ?? `Seat ${i + 1}`}: secret order "${(ORDERS[v(h[2]) % ORDERS.length] ?? '').replace(/-/g, ' ')}", ${v(h[1])} cove find${v(h[1]) === 1 ? '' : 's'}`);
      setBoards({ start, end, orders });
      setState('done');
    } catch (e: any) {
      setError(String(e?.shortMessage ?? e?.message ?? e).slice(0, 200));
      setState('idle');
    }
  };

  if (boards) {
    return (
      <div className="foglift">
        <b>The fog, lifted</b>
        <span>Every secret of this table, decrypted from the chain just now through Zama's public decryption: where each boat began and ended, its class, and the hidden coves and reefs.</span>
        <div className="fl-boards">
          <figure><Chart table={boards.start} me={0} reveal /><figcaption>Where they started</figcaption></figure>
          <figure><Chart table={boards.end} me={0} reveal /><figcaption>Where they ended</figcaption></figure>
        </div>
        <ul>{boards.orders.map((o) => <li key={o}>{o}</li>)}</ul>
      </div>
    );
  }
  return (
    <div className="foglift">
      <button className="btn gold small" onClick={lift} disabled={state !== 'idle'}>
        {state === 'opening' ? 'Opening the secrets on chain…' : state === 'reading' ? 'Decrypting through Zama…' : 'Lift the fog'}
      </button>
      <span className="hint">Anyone can open a finished table's secrets and check every boat.</span>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
