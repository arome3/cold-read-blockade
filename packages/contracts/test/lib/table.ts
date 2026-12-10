import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import * as fs from "fs";
import * as path from "path";
import * as hre from "hardhat";

/**
 * BlockadeTable against the engine.
 * - Differential: every bot table in fixtures/traces.json (made by tools/traces/make.ts) is replayed on the
 *   contract. After every action the public state, every boat's position, heat and grounding, every ping
 *   answer, verdict, spotted boat and side must match; at the end every order and every seat's salvage.
 * - Unit: the edge cases a trace never reaches.
 */
export const NONE = 255;
export const PHASE = ["none", "open", "bidding", "sides", "awaiting", "finished"];
export const loadTraces = (file?: string) => JSON.parse(fs.readFileSync(file ?? process.env.TRACES ?? path.join(__dirname, "..", "fixtures", "traces.json"), "utf8"));
export const ZERO32 = "0x" + "00".repeat(32);
export const NO_MOVE = [ZERO32, ZERO32, ZERO32];
export const hcu: Record<string, number[]> = {};
export const depth: Record<string, number[]> = {};
export const gas: Record<string, number[]> = {};
export const seconds: Record<string, number[]> = {};

export const defaultSettings = (o: any = {}) => ({
  seats: 2,
  openingMin: 2,
  strikes: 2,
  maxRounds: 0,
  heatLimit: 3,
  coves: 0,
  reefs: 0,
  pingsPerSeat: 1,
  signalsPerSeat: 0,
  whispersPerSeat: 0,
  movement: true,
  crew: false,
  seizeOnLoss: true,
  sides: false,
  orders: false,
  verdictTimeout: 1800,
  sideWindow: 120,
  timeBank: 240,
  timeIncrement: 15,
  ...o,
});
export const noMods = () => [0, 1, 2, 3].map(() => ({ freeExtraMove: false, pingEveryRound: false, extraPings: 0 }));

let modules: string[] | undefined;
let mergedAbi: any[] | undefined;

/** Deploys the modules once, then a table wired to them, seen through one ABI that merges every module. */
let factory: any;
/** The factory the mock tests open tables on (deployed on first use). */
export async function testFactory() {
  if (!factory) await deployTable(defaultSettings(), undefined, true);
  return factory;
}

/** One ABI for a table: the entry contract plus every routed module. */
export async function tableAbi() {
  const seen = new Set<string>();
  const out: any[] = [];
  for (const name of ["BlockadeTable", "TableSetup", "TableExtras", "TableSettle"]) {
    for (const f of (await hre.artifacts.readArtifact(name)).abi) {
      if (f.type === "constructor" || f.type === "fallback") continue;
      const key = `${f.type}:${f.name}:${(f.inputs ?? []).map((i: any) => i.type).join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

/** Opens a table on an already deployed TableFactory (Sepolia). */
export async function openOnFactory(factoryAddr: string, settings: any, mods: any) {
  const [creator] = await hre.ethers.getSigners();
  const f = await hre.ethers.getContractAt("TableFactory", factoryAddr);
  const receipt = await measure("open a table (factory clone)", () => f.createTable(settings, mods));
  const ev = receipt.logs.map((l: any) => { try { return f.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "TableCreated");
  return new hre.ethers.Contract(ev!.args.table, await tableAbi(), creator);
}

/** On a live network a fresh value can take a few seconds to reach the KMS; retry quietly. */
export async function retry<T>(f: () => Promise<T>, tries = hre.network.name === "hardhat" ? 1 : 40): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i + 1 >= tries) throw e;
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}
/** Every other trace runs on a clone made by the factory, as tables are opened in production. */
export async function deployTable(settings: any, mods = noMods(), useFactory = false) {
  if (!modules) {
    modules = [];
    const abis: any[] = [];
    for (const name of ["TableSetup", "TableMoves", "TableExtras", "TableSettle"]) {
      const m: any = await (await hre.ethers.getContractFactory(name)).deploy();
      await m.waitForDeployment();
      modules.push(await m.getAddress());
      if (name !== "TableMoves") abis.push(...(await hre.artifacts.readArtifact(name)).abi);
    }
    const seen = new Set<string>();
    mergedAbi = [];
    for (const f of [...(await hre.artifacts.readArtifact("BlockadeTable")).abi, ...abis]) {
      if (f.type === "constructor" || f.type === "fallback") continue;
      const key = `${f.type}:${f.name}:${(f.inputs ?? []).map((i: any) => i.type).join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      mergedAbi.push(f);
    }
  }
  const [creator] = await hre.ethers.getSigners();
  // the implementation locks itself at deploy, so every table, in tests too, is a clone
  void useFactory;
  {
    if (!factory) {
      const impl: any = await (await hre.ethers.getContractFactory("BlockadeTable")).deploy(...modules);
      await impl.waitForDeployment();
      factory = await (await hre.ethers.getContractFactory("TableFactory")).deploy(await impl.getAddress());
      await factory.waitForDeployment();
    }
    const receipt = await (await factory.createTable(settings, mods)).wait();
    const ev = receipt.logs.map((l: any) => factory.interface.parseLog(l)).find((e: any) => e?.name === "TableCreated");
    return new hre.ethers.Contract(ev.args.table, mergedAbi!, creator);
  }
}

export async function measure(label: string, txp: Promise<any> | (() => Promise<any>)) {
  const t0 = Date.now();
  // On a live network a load-balanced node may estimate against a block that lacks our last transaction;
  // pass a function to retry the send in that case.
  const send = typeof txp === "function" ? txp : () => txp;
  let tx: any;
  for (let i = 0; ; i++) {
    try {
      tx = await send();
      break;
    } catch (e: any) {
      const live = hre.network.name !== "hardhat" && typeof txp === "function";
      if (!live || i >= 4 || !/execution reverted|estimateGas/i.test(String(e?.message))) throw e;
      await new Promise((r) => setTimeout(r, 4000));
    }
  }
  const receipt = await tx.wait();
  (seconds[label] ??= []).push((Date.now() - t0) / 1000);
  const info = hre.fhevm.computeTransactionHCU(receipt);
  (hcu[label] ??= []).push(info.globalHCU);
  (depth[label] ??= []).push(info.maxHCUDepth);
  (gas[label] ??= []).push(Number(receipt.gasUsed));
  return receipt;
}

export async function enc(t: any, signer: any, values: number[]) {
  const input = hre.fhevm.createEncryptedInput(await t.getAddress(), signer.address);
  for (const v of values) input.add8(v);
  return input.encrypt();
}

/** Cells are row * 4 + column, both from 0. Seats may give `cells`, or `rows` and `cols` from 1. */
export const cellsOf = (seat: any): number[] => seat.cells ?? seat.rows.map((r: number, i: number) => (r - 1) * 4 + (seat.cols[i] - 1));

export async function joinSeat(t: any, signer: any, seat: any) {
  const e = await enc(t, signer, [...cellsOf(seat), ...seat.assignment]);
  await measure("join", () => t.connect(signer).join(seat.team, seat.fleet, seat.traits ?? [0, 0, 0, 0], e.handles.slice(0, 8), e.inputProof));
}

/** Row and column (from 1), heat and grounding of a boat, read by its owner. */
export async function readBoat(t: any, s: number, b: number, owner: any) {
  const h = await t.boatHandles(s, b);
  const cell = await decrypt8(t, h.cell, owner);
  const st = await decrypt8(t, h.state, owner);
  return { pos: [(cell >> 2) + 1, (cell & 3) + 1], heat: st >> 6, grounded: (st & 16) !== 0, flags: st & 63, hull: await decrypt8(t, h.hull, owner) };
}

export async function presetSecrets(t: any, hazards: { coves: number[]; reefs: number[] }, orders: { kind: number; n: number }[]) {
  const [creator] = await hre.ethers.getSigners();
  const pad = (xs: number[], n: number) => [...xs, ...Array(n - xs.length).fill(0)].slice(0, n);
  const vals = [...pad(hazards.coves, 3), ...pad(hazards.reefs, 3), ...pad(orders.map((o) => o.kind), 4), ...pad(orders.map((o) => o.n), 4)];
  const e = await enc(t, creator, vals);
  await measure("preset secrets", () => t.connect(creator).presetSecrets(e.handles.slice(0, 14), e.inputProof));
}

/** One move of (boat, d1, d2); a missing move is index 4, "no move". */
export async function moveInput(t: any, signer: any, move?: { boat: number; d1: number; d2: number }) {
  const m = move ?? { boat: 4, d1: 0, d2: 0 };
  const e = await enc(t, signer, [m.boat, m.d1, m.d2]);
  return { h: e.handles.slice(0, 3), proof: e.inputProof };
}

/** A bid or call with its moves: a second move goes first through `moveFirst`, as the client does. */
export async function withMoves(t: any, who: any, moves: any[], surrender: number, send: (m: { h: any; proof: string }) => Promise<any>, label: string) {
  if (moves.length === 2) {
    const m0 = await moveInput(t, who, moves[0]);
    await measure("move first (running hot)", () => t.connect(who).moveFirst(surrender, m0.h, m0.proof));
  }
  const m = await moveInput(t, who, moves[moves.length === 2 ? 1 : 0]);
  return measure(label, () => send(m));
}

export async function decrypt8(t: any, handle: string, signer: any) {
  const addr = await t.getAddress();
  return Number(await retry(() => hre.fhevm.userDecryptEuint(FhevmType.euint8, handle, addr, signer)));
}

/** Publishes nothing new: reads what the last call opened, decrypts it and relays it with its proof. */
export async function relayVerdict(t: any) {
  const handles: string[] = [...(await t.publishedHandles())];
  const t0 = Date.now();
  const pub: any = await retry(() => hre.fhevm.publicDecrypt(handles));
  (seconds["public decryption of a verdict"] ??= []).push((Date.now() - t0) / 1000);
  const receipt = await measure("finalize", () => t.finalize(pub.abiEncodedClearValues, pub.decryptionProof));
  const events = receipt.logs.map((l: any) => {
    try {
      return t.interface.parseLog(l);
    } catch {
      return null;
    }
  });
  const v = events.find((e: any) => e?.name === "Verdict");
  const spotted = events.filter((e: any) => e?.name === "Spotted").map((e: any) => ({ seat: Number(e.args.seat), boat: Number(e.args.boat), row: Number(e.args.row), col: Number(e.args.col) }));
  return { pass: v.args.pass as boolean, spotted, pub };
}

export async function sealSides(t: any, signers: any[], sides: number[]) {
  const who: boolean[] = [...(await t.sidesOf())];
  for (let s = 0; s < who.length; s++) {
    if (!who[s]) continue;
    const e = await enc(t, signers[s + 1], [sides[s] ?? 0]);
    await measure("seal a side", () => t.connect(signers[s + 1]).sealSide(e.handles[0], e.inputProof));
  }
}

export async function replayTrace(
  tr: any,
  signers: any[],
  openTable: (settings: any, mods: any) => Promise<any> = (s, m) => deployTable(s, m, tr.seed % 2 === 1),
  opts: { boatsEveryStep?: boolean; log?: (msg: string) => void } = {},
) {
  const boatsEveryStep = opts.boatsEveryStep ?? true;
        const mods = [0, 1, 2, 3].map((i) => tr.seats[i]?.mods ?? { freeExtraMove: false, pingEveryRound: false, extraPings: 0 });
        const t = await openTable(defaultSettings(tr.settings), mods);
        await presetSecrets(t, tr.hazards, tr.seats.map((s: any) => s.order));
        for (let s = 0; s < tr.seats.length; s++) await joinSeat(t, signers[s + 1], tr.seats[s]);
        await measure(`start (${tr.settings.seats} seats)`, () => t.start());
        for (let s = 0; s < tr.seats.length; s++) {
          const h = await t.seatHandles(s);
          expect(await decrypt8(t, h.orderKind, signers[s + 1]), `seat ${s} order`).to.eq(tr.seats[s].dealtOrder.kind);
        }

        for (let i = 0; i < tr.steps.length; i++) {
          const step = tr.steps[i];
          const a = step.action;
          const who = signers[a.seat + 1];
          const where = `seed ${tr.seed}, step ${i} (${a.type} by seat ${a.seat})`;
          expect(Number(await t.toAct()), `${where}: turn`).to.eq(a.seat);
          if (a.type === "ping") {
            const e = await enc(t, who, [a.lane]);
            await measure("ping", () => t.connect(who).ping(a.target, e.handles[0], e.inputProof));
            const h = await t.seatHandles(a.seat);
            expect(await decrypt8(t, h.pingAnswer, who), `${where}: ping answer`).to.eq(a.answer);
          } else if (a.type === "bid") {
            if (!(await t.hasBid())) {
              await measure("bid (opening)", () => t.connect(who).bid(a.q, a.lane, a.surrender, NO_MOVE, "0x"));
            } else {
              const label = a.moves.length === 2 ? "bid carrying the second move" : "bid with a move";
              await withMoves(t, who, a.moves, a.surrender, (m) => t.connect(who).bid(a.q, a.lane, a.surrender, m.h, m.proof), label);
            }
          } else {
            const label = a.moves.length === 2 ? "call carrying the second move" : "call with a move";
            await withMoves(t, who, a.moves, a.surrender, (m) => t.connect(who).challenge(a.surrender, m.h, m.proof), label);
            await measure(`sweep (${tr.settings.seats} seats)`, () => t.connect(who).sweep());
            if (PHASE[Number(await t.phase())] === "sides") await sealSides(t, signers, a.sides ?? []);
            expect(PHASE[Number(await t.phase())]).to.eq("awaiting");
            const r = await relayVerdict(t);
            expect(r.pass, `${where}: verdict`).to.eq(step.pass);
            expect(r.spotted, `${where}: spotted`).to.deep.eq(step.spotted ?? []);
          }
          await compare(t, step.after, where, signers, boatsEveryStep || i === tr.steps.length - 1);
          opts.log?.(`${where}: matches`);
        }

        // the end: every seat is settled, orders judged, finds paid
        expect(PHASE[Number(await t.phase())]).to.eq("finished");
        const last = tr.steps[tr.steps.length - 1].after;
        for (let s = 0; s < tr.seats.length; s++) {
          const rc = await measure("settle (judge one order)", () => t.settle(s));
          const h = await t.seatHandles(s);
          const doneH = rc.logs.map((l: any) => { try { return t.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "SettleRequested").args.doneHandle;
          const pub: any = await retry(() => hre.fhevm.publicDecrypt([doneH, h.finds]));
          await measure("record a settle", () => t.recordSettle(s, pub.abiEncodedClearValues, pub.decryptionProof));
          const info = await t.seatInfo(s);
          expect(info.orderDone, `seed ${tr.seed}: seat ${s} order done`).to.eq(last.seats[s].orderDone);
          expect(Number(info.salvage), `seed ${tr.seed}: seat ${s} salvage`).to.eq(last.seats[s].salvage);
        }
        await measure("reveal secrets", () => t.revealSecrets());
        const n = Number(await t.moveLogLength());
        await measure("reveal moves", () => t.revealMoves(0, n));
        if (n > 0) {
          const log: string[] = [...(await t.moveLog(0, 3))];
          const pub: any = await retry(() => hre.fhevm.publicDecrypt(log));
          expect(Object.keys(pub.clearValues)).to.have.length(3);
        }
        return t;
}

export async function compare(t: any, want: any, where: string, signers: any[], boats = true) {
    const phase = PHASE[Number(await t.phase())];
    expect(phase, `${where}: phase`).to.eq(want.phase);
    expect(Number(await t.winnerTeam()), `${where}: winner`).to.eq(want.winnerTeam ?? NONE);
    if (want.phase !== "finished") {
      expect(Number(await t.round()), `${where}: round`).to.eq(want.round);
      expect(Number(await t.opener()), `${where}: opener`).to.eq(want.opener);
      expect(Number(await t.toAct()), `${where}: toAct`).to.eq(want.toAct);
      expect(await t.hasBid(), `${where}: hasBid`).to.eq(want.bid !== null);
      if (want.bid) {
        const b = await t.standing();
        expect([Number(b.q), Number(b.lane), Number(b.seat)], `${where}: bid`).to.deep.eq([want.bid.q, want.bid.lane, want.bid.seat]);
      }
    }
    for (let s = 0; s < want.seats.length; s++) {
      const w = want.seats[s];
      const info = await t.seatInfo(s);
      const owner = signers[s + 1];
      expect(Number(info.strikes), `${where}: seat ${s} strikes`).to.eq(w.strikes);
      expect(info.out, `${where}: seat ${s} out`).to.eq(w.out);
      expect(info.pendingSurrender, `${where}: seat ${s} pending surrender`).to.eq(w.pendingSurrender);
      expect([...info.alive], `${where}: seat ${s} alive`).to.deep.eq(w.alive);
      expect([...info.seized], `${where}: seat ${s} seized`).to.deep.eq(w.seized);
      expect(Number(info.secondMoves), `${where}: seat ${s} heat gauge`).to.eq(w.secondMoves);
      expect(Number(info.pingsLeft), `${where}: seat ${s} pings left`).to.eq(w.pingsLeft);
      expect(Number(info.salvage), `${where}: seat ${s} salvage from sides`).to.eq(w.sideSalvage);
      if (!boats) continue;
      const sh = await t.seatHandles(s);
      expect(await decrypt8(t, sh.finds, owner), `${where}: seat ${s} finds`).to.eq(w.finds);
      for (let b = 0; b < 4; b++) {
        if (!w.alive[b]) continue;
        const r = await readBoat(t, s, b, owner);
        expect({ pos: r.pos, heat: r.heat, grounded: r.grounded }, `${where}: seat ${s} boat ${b}`).to.deep.eq({ pos: w.pos[b], heat: w.heat[b], grounded: w.grounded[b] });
      }
    }
  }

