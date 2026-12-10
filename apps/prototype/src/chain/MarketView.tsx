// The Market: fleet cosmetics sold by sealed bid for Salvage. A bid is an encrypted amount moved into escrow;
// when the lot closes only the winner and the price are opened. Losing bids are refunded, still encrypted.
import { useEffect, useState } from 'react';
import { useSlow } from '../lib';
import { type Address, type Hex } from 'viem';
import { publicClient, sendTx } from './fhe';
import { MARKET, MARKET_ABI, SALVAGE, balanceOf, encrypt64, ensureOperator, eventOf, opened } from './tokens';
import { usePlayerWallet } from './wallet';
import { world } from '../worldState';
import { play } from '../sound';

interface Lot {
  id: number;
  item: string;
  reserve: number;
  closesAt: number;
  closed: boolean;
  settled: boolean;
  winner: Address;
  price: number;
  bids: number;
  mine: boolean;
  refunded: boolean;
}
const PAINTS: Record<string, number> = { 'Hull paint: Night Heron': 0x9aa7ff, 'Lantern: Harmattan amber': 0xffc46b, 'Pennant: Green Kite': 0x7dffa8, 'Wake: Moonlit silver': 0xe6eef7, 'Harbour pass (trial lot)': 0xd4b26a };
const ZERO = '0x0000000000000000000000000000000000000000';
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Cosmetics this address has won, by item name (used by the 3D strait). */
export function ownedCosmetics(): string[] {
  try {
    return JSON.parse(localStorage.getItem('blockade.cosmetics') ?? '[]');
  } catch {
    return [];
  }
}

export default function MarketView({ onExit }: { onExit: () => void }) {
  const { wallet, error: walletError } = usePlayerWallet();
  const [lots, setLots] = useState<Lot[]>([]);
  const [bal, setBal] = useState<bigint | null>(null);
  const [busy, setBusy] = useState('');
  const [busyLot, setBusyLot] = useState(-1);
  const [error, setError] = useState('');
  const [amount, setAmount] = useState<Record<number, string>>({});
  const [now, setNow] = useState(Date.now() / 1000);
  const slow = useSlow(true, 20000);

  useEffect(() => () => world.set({ paint: null }), []);
  const load = async () => {
    if (!wallet) return;
    const n = Number(await publicClient.readContract({ address: MARKET, abi: MARKET_ABI, functionName: 'lotCount' }));
    // every lot at once: one round trip to the node instead of one per lot
    const out: Lot[] = await Promise.all(
      Array.from({ length: n }, async (_, id) => {
        const [l, esc, refunded] = (await Promise.all([
          publicClient.readContract({ address: MARKET, abi: MARKET_ABI, functionName: 'lot', args: [id] }),
          publicClient.readContract({ address: MARKET, abi: MARKET_ABI, functionName: 'escrowOf', args: [id, wallet.address] }),
          publicClient.readContract({ address: MARKET, abi: MARKET_ABI, functionName: 'refunded', args: [id, wallet.address] }),
        ])) as any[];
        return { id, item: l[0], reserve: Number(l[1]), closesAt: Number(l[2]), closed: l[3], settled: l[4], winner: l[5], price: Number(l[6]), bids: Number(l[7]), mine: !/^0x0+$/.test(esc as Hex), refunded };
      }),
    );
    setLots(out);
    const won = out.filter((l) => l.settled && l.winner.toLowerCase() === wallet.address.toLowerCase()).map((l) => l.item);
    try {
      localStorage.setItem('blockade.cosmetics', JSON.stringify(won));
    } catch {}
    balanceOf(wallet, SALVAGE).then(setBal).catch(() => {});
  };
  useEffect(() => {
    load().catch((e) => setError(String(e?.shortMessage ?? e?.message).slice(0, 200)));
    const t = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(t);
  }, [wallet]);

  const run = async (label: string, f: () => Promise<void>) => {
    setBusy(label);
    setError('');
    try {
      await f();
      await load();
    } catch (e: any) {
      setError(String(e?.shortMessage ?? e?.message ?? e).slice(0, 300));
    } finally {
      setBusy('');
    }
  };

  const bid = (l: Lot) =>
    run(`Sealing your bid for ${l.item}…`, async () => {
      const v = BigInt(Math.max(0, Math.floor(Number(amount[l.id] ?? '0'))));
      if (v <= 0n) throw new Error('Enter how much salvage to bid');
      await ensureOperator(wallet!, SALVAGE, MARKET);
      const e = await encrypt64(wallet!, MARKET, v);
      await sendTx(wallet!, MARKET, MARKET_ABI, 'bid', [l.id, e.handle, e.proof]);
    });

  const reveal = (l: Lot) =>
    run('Opening the winner and the price…', async () => {
      let handles: Hex[];
      if (!l.closed) {
        const rc = await sendTx(wallet!, MARKET, MARKET_ABI, 'close', [l.id]);
        const ev = eventOf(MARKET_ABI, rc, 'Closing');
        handles = [ev.bestHandle, ev.indexHandle];
      } else {
        const logs = await publicClient.getContractEvents({ address: MARKET, abi: MARKET_ABI, eventName: 'Closing', args: { id: BigInt(l.id) }, fromBlock: (await publicClient.getBlockNumber()) - 40_000n } as any);
        const ev: any = (logs.at(-1) as any).args;
        handles = [ev.bestHandle, ev.indexHandle];
      }
      const pub = await opened(wallet!, handles);
      await sendTx(wallet!, MARKET, MARKET_ABI, 'settle', [l.id, pub.abiEncodedClearValues, pub.decryptionProof]);
    });

  const refund = (l: Lot) => run('Taking your bid back…', () => sendTx(wallet!, MARKET, MARKET_ABI, 'refund', [l.id]).then(() => {}));

  const me = wallet?.address.toLowerCase();
  const left = (s: number) => {
    const d = Math.max(0, Math.floor(s - now));
    return d > 86400 ? `${Math.floor(d / 86400)}d ${Math.floor((d % 86400) / 3600)}h` : `${Math.floor(d / 3600)}h ${Math.floor((d % 3600) / 60)}m ${d % 60}s`;
  };
  const kind = (item: string) => item.split(':')[0].replace(/ \(.*\)/, '');
  const title = (item: string) => (item.includes(':') ? item.split(':')[1].trim() : item.replace(' (trial lot)', ''));
  return (
    <div className="stack market-wrap" id="market">
      <header className="page-head">
        <p className="eyebrow">Sealed-bid auctions · Salvage</p>
        <h1 className="display">The <em>Market</em></h1>
        <p className="lead">Fleet cosmetics, sold by sealed bid. Your bid is encrypted and moved into escrow; nobody, not even the Market, sees it. At close only the winner and the price are opened. Losing bids come back, still encrypted.</p>
      </header>
      <div className="hud static">
        <div className="hud-cell"><span>Wallet</span><b className="mono">{wallet ? short(wallet.address) : walletError || 'Setting up…'}</b></div>
        <div className="hud-cell"><span>Gas</span><b>Sponsored</b></div>
        <div className="hud-cell"><span>Your Salvage</span><b className="brass" id="salvage-balance">{bal === null ? '…' : bal.toString()}</b></div>
        <div className="hud-cell grow status"><span>Status</span><b className={busy ? 'busy-text' : ''}>{busy || 'Earn Salvage at Sepolia tables; claim it from the results.'}</b></div>
      </div>
      {error && <div className="panel warn">{error}</div>}
      <div className="lots">
        {lots.map((l) => {
          const open = now < l.closesAt && !l.closed;
          const won = l.settled && l.winner.toLowerCase() === me;
          const hex = `#${(PAINTS[l.item] ?? 0xd4b26a).toString(16).padStart(6, '0')}`;
          return (
            <div className={`lot ${won ? 'won' : ''} ${open ? 'open' : 'shut'}`} key={l.id} data-lot={l.id} style={{ ['--paint' as any]: hex }} onMouseEnter={() => { play('hover'); world.set({ paint: PAINTS[l.item] ?? null }); }} onMouseLeave={() => world.set({ paint: null })}>
              <div className="swatch"><span className="lot-kind">{kind(l.item)}</span>{open ? <span className="chip live">Live</span> : <span className="chip">{l.settled ? (l.winner === ZERO ? 'No sale' : 'Sold') : 'Closed'}</span>}</div>
              <div className="lot-body">
                <b className="lot-title">{title(l.item)}</b>
                <div className="lot-meta">
                  <div><span>Reserve</span><b>{l.reserve}</b></div>
                  <div><span>Sealed bids</span><b>{l.bids}</b></div>
                  <div><span>{open ? 'Closes in' : l.settled && l.winner !== ZERO ? 'Price' : 'Status'}</span><b className="mono">{open ? left(l.closesAt) : l.settled ? (l.winner === ZERO ? '—' : l.price) : 'Unopened'}</b></div>
                </div>
                {l.settled && l.winner !== ZERO && <p className="hint">Sold to {l.winner.toLowerCase() === me ? 'you' : short(l.winner)}</p>}
                {won && <p className="ok">Yours. Your boats fly it on the strait.</p>}
                {open && !l.mine && (
                  <div className="bid-box">
                    <input type="number" min={1} placeholder="Salvage" value={amount[l.id] ?? ''} onChange={(e) => setAmount({ ...amount, [l.id]: e.target.value })} />
                    <button className="btn gold small" onClick={() => { setBusyLot(l.id); bid(l); }} disabled={!!busy || !wallet}>{busy && busyLot === l.id ? 'Sealing…' : 'Seal bid'}</button>
                  </div>
                )}
                {open && l.mine && <p className="sealed-note">🔒 Your sealed bid is in. Only you can read it.</p>}
                {!open && !l.settled && <button className="btn small" onClick={() => { setBusyLot(l.id); reveal(l); }} disabled={!!busy || !wallet}>{busy && busyLot === l.id ? 'Opening…' : 'Open the result'}</button>}
                {l.settled && l.mine && !won && !l.refunded && <button className="btn small" onClick={() => { setBusyLot(l.id); refund(l); }} disabled={!!busy}>{busy && busyLot === l.id ? 'Returning…' : 'Take my bid back'}</button>}
                {l.settled && l.mine && !won && l.refunded && <p className="hint">Your bid was returned.</p>}
              </div>
            </div>
          );
        })}
        {!lots.length && <p className="panel loading-lots"><span className="spin" /> Reading the sealed lots from Sepolia… Bids stay encrypted; only the lot list is public.</p>}
        {!lots.length && slow && (
          <p className="hint">
            Public Sepolia nodes can take up to a minute. Still reading… <button className="btn small ghost" onClick={() => { setError(''); load().catch((e) => setError(String(e?.shortMessage ?? e?.message).slice(0, 200))); }}>Try again</button>
          </p>
        )}
      </div>
      <div className="row"><button className="btn ghost" onClick={onExit}>← Back</button></div>
    </div>
  );
}
