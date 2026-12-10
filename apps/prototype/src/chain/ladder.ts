// The ladder on Sepolia: the shared rules (@blockade/ladder) with this deployment's addresses.
import { type LadderPlaces, computeLadder as compute, latestLadder as latest } from '@blockade/ladder';
import type { Address, PublicClient } from 'viem';
import contracts from './contracts.json';

export { LADDER_RULES, encodeLadder, utcDay, type LadderFile, type LadderPlayer } from '@blockade/ladder';
const C: any = contracts;
export const LADDER_ABI = (C.ladder ?? []) as any[];
export const LADDER = C.sepolia.contracts.Ladder?.address as Address | undefined;
export const sepoliaPlaces = (): LadderPlaces => ({
  ladder: LADDER!,
  arena: C.sepolia.contracts.Arena.address,
  ladderBlock: BigInt(C.sepolia.contracts.Ladder?.block ?? 0),
  arenaBlock: BigInt(C.sepolia.contracts.Arena.block),
  abi: { ladder: LADDER_ABI, arena: C.arena, table: C.table },
});
export const computeLadder = (pc: PublicClient, day: number, cutoff: bigint) => compute(pc, day, cutoff, sepoliaPlaces());
export const latestLadder = (pc: PublicClient) => (LADDER ? latest(pc, sepoliaPlaces()) : Promise.resolve(null));
