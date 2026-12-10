// The voyage logbook on Sepolia: every recorded run, replayed here with the engine's rules before it is ranked.
import { type VoyageTranscript, replayVoyage } from '@blockade/engine';
import { type Address, type Hex, hexToString, keccak256 } from 'viem';
import contracts from './contracts.json';
import { publicClient } from './fhe';

const C: any = contracts;
export const VOYAGEBOOK = C.sepolia.contracts.VoyageBook?.address as Address;
export const VOYAGEBOOK_ABI = (C.voyagebook ?? []) as any[];
const FROM = BigInt(C.sepolia.contracts.VoyageBook?.block ?? 0);

export const dayOf = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 86_400_000);

export interface LogEntry {
  player: Address;
  day: number;
  seed: number;
  score: number;
  status: number;
  block: bigint;
  verified: boolean;
  problems: string[];
  tables: number;
  crates: number;
  pages: number;
  name: string;
}

/** Every run recorded for a day (0 = free voyages), each replayed from its transcript. */
export async function logbook(day: number): Promise<LogEntry[] & { unreadable?: number }> {
  if (!VOYAGEBOOK) return [];
  const top = await publicClient.getBlockNumber({ cacheTime: 0 });
  const out: LogEntry[] = [];
  let unreadable = 0;
  for (let a = FROM; a <= top; a += 10_000n) {
    const b = a + 9_999n < top ? a + 9_999n : top;
    let logs: any[] = [];
    try {
      logs = await publicClient.getContractEvents({ address: VOYAGEBOOK, abi: VOYAGEBOOK_ABI, eventName: 'Recorded', args: { day }, fromBlock: a, toBlock: b } as any);
    } catch {
      // public nodes prune old logs: skip that stretch and say so, rather than fail the whole page
      unreadable++;
      continue;
    }
    for (const l of logs) {
      const x = l.args;
      let verified = false;
      let problems: string[] = [];
      let tables = 0;
      let crates = 0;
      let pages = 0;
      let name = '';
      try {
        if (keccak256(x.data as Hex) !== x.transcript) throw new Error('the transcript does not match its hash');
        const tr = JSON.parse(hexToString(x.data as Hex)) as VoyageTranscript;
        const r = replayVoyage(tr);
        name = tr.player;
        problems = [...r.problems];
        if (r.score !== Number(x.score)) problems.push(`claims ${x.score}, replays to ${r.score}`);
        if (tr.seed !== Number(x.seed)) problems.push('the seed differs from the one recorded');
        if (day !== 0 && (!tr.daily || dayOf(tr.daily) !== day)) problems.push('not this daily strait');
        verified = problems.length === 0;
        tables = r.tables;
        crates = r.voyage.crates;
        pages = r.voyage.pages.length;
      } catch (e) {
        problems.push((e as Error).message);
      }
      out.push({ player: x.player, day, seed: Number(x.seed), score: Number(x.score), status: Number(x.status), block: l.blockNumber, verified, problems, tables, crates, pages, name });
    }
  }
  return Object.assign(out, { unreadable });
}
