// Computes the ranked ladder from Sepolia and, with --publish, publishes it for today (UTC) from the deployer.
// --check recomputes the latest published ladder over its own cutoff block and compares the bytes.
// Usage: npx tsx tools/ladder/rate.mts [--publish | --check]
import fs from 'node:fs';
import { computeLadder, encodeLadder, latestLadder, utcDay } from '@blockade/ladder';
import { createPublicClient, createWalletClient, http, keccak256 } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { sepolia } from 'viem/chains';

const root = new URL('../../', import.meta.url);
const env = Object.fromEntries(fs.readFileSync(new URL('.env', root), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
const C = JSON.parse(fs.readFileSync(new URL('apps/prototype/src/chain/contracts.json', root), 'utf8'));
const RPC = process.env.SEPOLIA_RPC ?? env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const pc = createPublicClient({ chain: sepolia, transport: http(RPC) });
const places = {
  ladder: C.sepolia.contracts.Ladder.address,
  arena: C.sepolia.contracts.Arena.address,
  ladderBlock: BigInt(C.sepolia.contracts.Ladder.block),
  arenaBlock: BigInt(C.sepolia.contracts.Arena.block),
  abi: { ladder: C.ladder, arena: C.arena, table: C.table },
};

if (process.argv.includes('--check')) {
  const pub = await latestLadder(pc as any, places);
  if (!pub) throw new Error('nothing published yet');
  const again = encodeLadder(await computeLadder(pc as any, pub.file.day, BigInt(pub.file.cutoffBlock), places));
  console.log(`day ${pub.file.day}: stored hash ${pub.matches ? 'matches' : 'DOES NOT match'} the calldata; recomputed ${keccak256(again) === pub.root ? 'identical' : 'DIFFERENT'}`);
} else {
  // 30 blocks back: a load-balanced node that trails the head would otherwise miss recent logs
  const cutoff = (await pc.getBlockNumber({ cacheTime: 0 })) - 30n;
  const f = await computeLadder(pc as any, utcDay(), cutoff, places);
  console.log(JSON.stringify({ day: f.day, cutoff: f.cutoffBlock, games: f.games.length, skipped: f.skipped, top: f.players.slice(0, 10) }, null, 2));
  if (process.argv.includes('--publish')) {
    const account = privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY as any);
    const w = createWalletClient({ account, chain: sepolia, transport: http(RPC) });
    const hash = await w.writeContract({ address: places.ladder, abi: C.ladder, functionName: 'publish', args: [f.day, cutoff, encodeLadder(f)], gasPrice: ((await pc.getBlock()).baseFeePerGas ?? 0n) * 2n + 200_000n } as any);
    console.log('published', hash, (await pc.waitForTransactionReceipt({ hash })).status);
  }
}
