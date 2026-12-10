// End-to-end check of the house: open a table on Sepolia as a player, summon house bots through the Arena,
// and play the player's seat with an engine bot until the table settles.
import { type Hex, keccak256, toHex, concat } from 'viem';
import { ARENA, ARENA_ABI, TABLE_ABI, sendTx, sponsoredWallet } from '../../prototype/src/chain/fhe';
import { DEFAULT_SETTINGS, LocalBot, openTable } from '../../prototype/src/chain/game';

const log = (m: string) => console.log(`${new Date().toISOString()} [player] ${m}`);
const key = (process.env.PLAYER_KEY ?? keccak256(concat([process.env.DEPLOYER_PRIVATE_KEY as Hex, toHex('blockade-house-selftest')]))) as Hex;
const trustAtLeast = Number(process.env.TRUST ?? 4);
const w = await sponsoredWallet(key);
if (process.env.VOYAGE) {
  // a whole voyage played by an engine policy for the player, recorded on Sepolia, then read back and replayed
  const E = await import('@blockade/engine');
  const { VOYAGEBOOK, VOYAGEBOOK_ABI, dayOf, logbook } = await import('../../prototype/src/chain/logbook');
  const daily = new Date().toISOString().slice(0, 10);
  const FLEET = [{ name: 'Heron', cls: 'skiff' as const }, { name: 'Kite', cls: 'skiff' as const }, { name: 'Barge', cls: 'freighter' as const }, { name: 'Swift', cls: 'runner' as const }];
  let v = E.createVoyage({ daily, fleet: FLEET });
  const ops: any[] = [];
  const step = (o: any) => { v = E.applyOp(v, o); ops.push(o); };
  for (let g = 0; g < 200 && v.status !== 'cleared' && v.status !== 'lost'; g++) {
    if (v.status === 'route') step({ op: 'choose', kind: v.step === 1 ? 'cove' : 'market' });
    else if (v.status === 'reward') step({ op: 'reward', r: v.rewardOptions[0] });
    else if (v.stop === 'boss' && !v.dealTaken[v.act]) step({ op: 'deal' });
    else if (E.tableFor(v, 'Selftest')) {
      const plan = E.tableFor(v, 'Selftest')!;
      let t = E.createTable({ seats: plan.seats, settings: plan.settings, seed: plan.seed });
      const humanFalseRate = v.record.called ? v.record.false / v.record.called : undefined;
      for (let i = 0; i < 500 && t.phase === 'bidding'; i++) t = t.toAct === 0 ? E.playBotTurn(t, 0, E.act, { policy: E.POLICIES.clerk }) : E.playBotTurn(t, t.toAct, E.act, { policy: plan.policies[t.toAct], humanSeat: 0, humanFalseRate });
      ops.push({ op: 'table', actions: t.actions });
      v = E.finishTable(v, t);
    } else step({ op: 'leave' });
  }
  const tr = { version: 1, player: 'Selftest', seed: v.seed, daily, fleet: FLEET, ops };
  const r = E.replayVoyage(tr as any);
  log(`voyage ${v.status}, score ${r.score}, ${r.tables} tables, transcript ${JSON.stringify(tr).length} bytes, replays: ${r.ok}`);
  const rc = await sendTx(w, VOYAGEBOOK, VOYAGEBOOK_ABI, 'record', [dayOf(daily), tr.seed, r.score, v.status === 'cleared' ? 1 : 2, toHex(JSON.stringify(tr))]);
  log(`recorded in block ${rc.blockNumber}, gas ${rc.gasUsed}`);
  await new Promise((ok) => setTimeout(ok, 15000));
  const rows = await logbook(dayOf(daily));
  for (const x of rows) log(`logbook: ${x.player} score ${x.score} verified ${x.verified} ${x.problems.join('; ')}`);
  process.exit(0);
}

if (process.env.STAKES) {
  // two players stake test cUSDT at a 2-seat Lobby table, play it out, and the pot is paid after 95 blocks
  const T = await import('../../prototype/src/chain/tokens');
  const { DEFAULT_SETTINGS, attachTable: attach } = await import('../../prototype/src/chain/game');
  const ws = [w, await sponsoredWallet(keccak256(concat([key, toHex('stakes-2')])))];
  const ante = 2n * 10n ** 6n;
  for (const x of ws) {
    if ((await T.balanceOf(x, T.CUSDT)) < ante) await T.faucetCusdt(x, 10n);
    log(`${x.address} cUSDT ${T.fmtUnits(await T.balanceOf(x, T.CUSDT), 6)}`);
  }
  const before = await Promise.all(ws.map((x) => T.balanceOf(x, T.CUSDT)));
  const rc = await sendTx(w, T.LOBBY, T.LOBBY_ABI, 'openInvite', [{ ...DEFAULT_SETTINGS, seats: 2 }, [], ante]);
  const id = BigInt(T.eventOf(T.LOBBY_ABI, rc, 'GameOpened').id);
  const table = T.eventOf(T.LOBBY_ABI, rc, 'GameOpened').table;
  log(`stake table #${id} at ${table}`);
  const bots: any[] = [];
  for (const [i, x] of ws.entries()) {
    await T.ensureOperator(x, T.CUSDT, T.LOBBY);
    const p = await sendTx(x, T.LOBBY, T.LOBBY_ABI, 'payAnte', [id]);
    const pub = await T.opened(x, [T.eventOf(T.LOBBY_ABI, p, 'AntePending').okHandle]);
    const c = await sendTx(x, T.LOBBY, T.LOBBY_ABI, 'confirmAnte', [id, x.address, pub.abiEncodedClearValues, pub.decryptionProof]);
    log(`stake ${i + 1} confirmed: ${T.eventOf(T.LOBBY_ABI, c, 'AnteConfirmed')?.ok}`);
    const b = new LocalBot(table, x, ['clerk', 'fence'][i]);
    await b.joinRandom([0, 0, 1, 3]);
    bots.push(b);
  }
  void attach;
  for (;;) {
    try {
      const s = await bots[0].snapshot();
      if (s.phase === 'open' && s.joined === s.totalSeats) await sendTx(bots[1].w, table, TABLE_ABI, 'start', []);
      if (s.phase === 'finished' && s.settled.every(Boolean)) break;
      for (const b of bots) { const line = await b.step(s); if (line) { log(line); break; } }
    } catch (e: any) { log(String(e?.shortMessage ?? e?.message).slice(0, 160)); }
    await new Promise((ok) => setTimeout(ok, 3000));
  }
  log('table over; waiting 95 blocks for the pot');
  for (;;) {
    try {
      const p = await sendTx(w, T.LOBBY, T.LOBBY_ABI, 'payOut', [id]);
      const ev = T.eventOf(T.LOBBY_ABI, p, 'PaidOut');
      log(`paid ${ev.winners.join(',')} ${T.fmtUnits(ev.each, 6)} each`);
      break;
    } catch (e: any) {
      if (!/TooEarly|revert/i.test(String(e?.message))) throw e;
      await new Promise((ok) => setTimeout(ok, 60000));
    }
  }
  const after = await Promise.all(ws.map((x) => T.balanceOf(x, T.CUSDT)));
  log(`cUSDT before ${before.map((b) => T.fmtUnits(b, 6)).join(' ')} after ${after.map((b) => T.fmtUnits(b, 6)).join(' ')}`);
  console.log('STAKES DONE');
  process.exit(0);
}

if (process.env.RANKED) {
  // a ranked table of three players (no Arena labels), each seat played by an engine policy from this process
  const { openRanked, attachTable: attach } = await import('../../prototype/src/chain/game');
  const ws = [w, ...(await Promise.all([1, 2].map((i) => sponsoredWallet(keccak256(concat([key, toHex(`ranked-${i}`)]))))))];
  const t = await openRanked(w, 3, log);
  const bots = ws.map((x, i) => new LocalBot(t, x, ['clerk', 'fence', 'colonel'][i]));
  for (const b of bots) await b.joinRandom([0, 0, 1, 3]);
  log(`all seated; watch at ?watch=${t}`);
  const t0 = Date.now();
  for (;;) {
    try {
      const s = await bots[0].snapshot();
      if (s.phase === 'open' && s.joined === s.totalSeats) await sendTx(bots[2].w, t, TABLE_ABI, 'start', []);
      if (s.phase === 'finished' && s.settled.every(Boolean)) {
        log(`ranked table finished in ${Math.round((Date.now() - t0) / 1000)} s; salvage ${s.salvage.join(' ')}`);
        console.log(`TABLE ${t}`);
        process.exit(0);
      }
      for (const b of bots) {
        const line = await b.step(s);
        if (line) {
          log(line);
          break;
        }
      }
    } catch (e: any) {
      log(String(e?.shortMessage ?? e?.message).slice(0, 200));
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  void attach;
}
const me = process.env.TABLE ? new LocalBot(process.env.TABLE as any, w, 'clerk') : null!;
let table = process.env.TABLE as any;
if (me) {
  // finish a table this key already sits at
  const { attachTable } = await import('../../prototype/src/chain/game');
  const c = await attachTable(table, w);
  me.seat = c.seat;
  me.fromBlock = c.fromBlock + 37_000n; // the table is recent; public nodes cap log ranges
  await me.refreshOwn();
  log(`back at seat ${me.seat + 1} of ${table}`);
}
const player = me ?? (await (async () => {
  table = (await openTable(w, [], log, DEFAULT_SETTINGS, 3)).table;
  const b = new LocalBot(table, w, 'clerk');
  await b.joinRandom([0, 0, 1, 3]);
  log(`took seat ${b.seat + 1}; summoning 2 house bots (trust >= ${trustAtLeast})`);
  await sendTx(w, ARENA, ARENA_ABI, 'summon', [table, 2, trustAtLeast]);
  return b;
})());
const t0 = Date.now();
for (;;) {
  try {
    const s = await player.snapshot();
    if (s.phase === 'finished' && s.settled.slice(0, s.totalSeats).every(Boolean)) {
      log(`finished in ${Math.round((Date.now() - t0) / 1000)} s: winner team ${s.winnerTeam}, salvage ${s.salvage.slice(0, 3).join(' ')}`);
      const trust = await (await import('../../prototype/src/chain/fhe')).publicClient.readContract({ address: ARENA, abi: ARENA_ABI, functionName: 'trustOfMany', args: [s.seats?.map?.((x: any) => x.player) ?? []] }).catch(() => null);
      if (trust) log(`seat trust: ${trust}`);
      console.log(`TABLE ${table}`);
      process.exit(0);
    }
    const line = await player.step(s);
    if (line) log(line);
  } catch (e: any) {
    log(String(e?.shortMessage ?? e?.message).slice(0, 200));
  }
  await new Promise((r) => setTimeout(r, 4000));
}
void TABLE_ABI;
