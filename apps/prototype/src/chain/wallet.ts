// The player's wallet outside a table: the same key the table screen makes (kept in this browser), gas paid by
// the game. A developer key in the URL fragment (#key=0x…) takes its place.
import { useEffect, useState } from 'react';
import type { Hex } from 'viem';
import { type ChainWallet, sponsoredWallet } from './fhe';
import { playerKey } from './game';

export function usePlayerWallet() {
  const [w, setW] = useState<ChainWallet | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const dev = new URLSearchParams(location.hash.slice(1)).get('key') as Hex | null;
    sponsoredWallet(dev ?? playerKey())
      .then((x) => {
        setW(x);
        try {
          localStorage.setItem('blockade.playerAddress', x.address);
        } catch {}
      })
      .catch((e) => setError(String(e?.shortMessage ?? e?.message).slice(0, 200)));
  }, []);
  return { wallet: w, error };
}
