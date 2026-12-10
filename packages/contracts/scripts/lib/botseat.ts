// One bot playing one seat of a table on chain, with only what that seat may know: public state and logs,
// plus its own boats, decrypted. Decisions come from the engine's bot policies via `tableFromChain`.
import { FhevmType } from "@fhevm/hardhat-plugin";
import * as hre from "hardhat";
import { ChainEvent, ChainSnapshot, POLICIES, Rng, decide, decideSide, hashSeed, tableFromChain } from "../../../engine/src/index";

const PHASES = ["none", "open", "bidding", "sides", "awaiting", "finished"] as const;
const ZERO32 = "0x" + "00".repeat(32);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const live = () => hre.network.name !== "hardhat";

async function retry<T>(f: () => Promise<T>, tries = live() ? 40 : 1): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await f();
    } catch (e) {
      if (i + 1 >= tries) throw e;
      await sleep(3000);
    }
  }
}

async function send(f: () => Promise<any>) {
  for (let i = 0; ; i++) {
    try {
      return await (await f()).wait();
    } catch (e: any) {
      if (!live() || i >= 4 || !/execution reverted|estimateGas/i.test(String(e?.message))) throw e;
      await sleep(4000);
    }
  }
}

export interface BotSeatOptions {
  policy?: string;
  fleet?: number[];
  traits?: number[];
  log?: (msg: string) => void;
  seed?: number;
}

export class BotSeat {
  seat = -1;
  private own = { cells: [0, 0, 0, 0], states: [0, 0, 0, 0], assignment: [0, 1, 2, 3] };
  private pings: { target: number; lane: number; count: number }[] = [];
  private rng: Rng;
  private fromBlock = 0;
  private policy: string;

  constructor(
    readonly t: any,
    readonly signer: any,
    readonly opts: BotSeatOptions = {},
  ) {
    this.policy = opts.policy ?? "captain";
    this.rng = new Rng(opts.seed ?? hashSeed(signer.address));
  }

  private log(msg: string) {
    this.opts.log?.(`seat ${this.seat} (${this.policy}): ${msg}`);
  }

  private get addr() {
    return this.t.getAddress() as Promise<string>;
  }

  private async enc(values: number[]) {
    const input = hre.fhevm.createEncryptedInput(await this.addr, this.signer.address);
    for (const v of values) input.add8(v);
    return input.encrypt();
  }

  private async dec(handle: string) {
    const a = await this.addr;
    return Number(await retry(() => hre.fhevm.userDecryptEuint(FhevmType.euint8, handle, a, this.signer)));
  }

  async join(team = 0) {
    const fleet = this.opts.fleet ?? [0, 0, 1, 3];
    const cells = [0, 1, 2, 3].map(() => this.rng.int(16));
    const assignment = this.rng.shuffle([0, 1, 2, 3]);
    const e = await this.enc([...cells, ...assignment]);
    await send(() => this.t.connect(this.signer).join(team, fleet, this.opts.traits ?? [0, 0, 0, 0], e.handles.slice(0, 8), e.inputProof));
    this.seat = Number(await this.t.seatOf(this.signer.address));
    this.own = { cells, states: [0, 0, 0, 0], assignment };
    if (!this.fromBlock) this.fromBlock = Math.max(0, (await hre.ethers.provider.getBlockNumber()) - 50);
    this.log(`joined with fleet ${fleet.join(",")}`);
  }

  /** Refresh this seat's own boats after it moves (heat and grounding can change in ways only it may read). */
  private async refreshOwn() {
    for (let b = 0; b < 4; b++) {
      const info = await this.t.seatInfo(this.seat);
      if (!info.alive[b]) continue;
      const h = await this.t.boatHandles(this.seat, b);
      this.own.cells[b] = await this.dec(h.cell);
      this.own.states[b] = await this.dec(h.state);
    }
  }

  private async events(): Promise<ChainEvent[]> {
    const logs = await this.t.queryFilter("*" as any, this.fromBlock);
    const out: ChainEvent[] = [];
    for (const l of logs as any[]) {
      const e = l.fragment?.name;
      const a = l.args;
      if (!e || !a) continue;
      if (e === "BidMade") out.push({ type: "bid", round: Number(a.round), seat: Number(a.seat), q: Number(a.q), lane: Number(a.lane) });
      else if (e === "Called") out.push({ type: "call", round: Number(a.round), seat: Number(a.seat), q: Number(a.q), lane: Number(a.lane), bidder: Number(a.bidder) });
      else if (e === "Verdict") out.push({ type: "verdict", round: Number(a.round), pass: a.pass, caller: Number(a.caller), bidder: Number(a.bidder), loser: Number(a.loser), q: 0, lane: 0 });
      else if (e === "Surrendered") out.push({ type: "surrender", round: Number(a.round), seat: Number(a.seat), boat: Number(a.boat) });
      else if (e === "Out") out.push({ type: "out", seat: Number(a.seat), reason: Number(a.reason) });
      else if (e === "Spotted") out.push({ type: "spotted", round: Number(a.round), seat: Number(a.seat), boat: Number(a.boat), row: Number(a.row), col: Number(a.col) });
      else if (e === "Pinged") out.push({ type: "ping", round: Number(a.round), seat: Number(a.seat), target: Number(a.target) });
    }
    // a verdict carries the bid it settled: take it from the call before it
    let lastCall: any;
    for (const e of out) {
      if (e.type === "call") lastCall = e;
      if (e.type === "verdict" && lastCall) Object.assign(e, { q: lastCall.q, lane: lastCall.lane });
    }
    return out;
  }

  async snapshot(): Promise<ChainSnapshot> {
    const s = await this.t.settings();
    const n = Number(s.seats);
    const seats = [];
    for (let i = 0; i < n; i++) {
      const x = await this.t.seatInfo(i);
      seats.push({
        team: Number(x.team),
        fleet: [...x.fleet].map(Number),
        traits: [...x.traits].map(Number),
        strikes: Number(x.strikes),
        out: x.out,
        pendingSurrender: x.pendingSurrender,
        alive: [...x.alive],
        pingsLeft: Number(x.pingsLeft),
        pingUsedThisRound: x.pingUsedThisRound,
        secondMoves: Number(x.secondMoves),
        mods: { freeExtraMove: x.mods.freeExtraMove, pingEveryRound: x.mods.pingEveryRound, extraPings: Number(x.mods.extraPings) },
      });
    }
    const hasBid = await this.t.hasBid();
    const b = hasBid ? await this.t.standing() : null;
    return {
      settings: {
        seats: n,
        openingMin: Number(s.openingMin),
        strikes: Number(s.strikes),
        heatLimit: Number(s.heatLimit),
        movement: s.movement,
        crew: s.crew,
        sides: s.sides,
        orders: s.orders,
        pingsPerSeat: Number(s.pingsPerSeat),
      },
      round: Number(await this.t.round()),
      opener: Number(await this.t.opener()),
      toAct: Number(await this.t.toAct()),
      phase: PHASES[Number(await this.t.phase())] as any,
      bid: b ? { q: Number(b.q), lane: Number(b.lane), seat: Number(b.seat) } : null,
      seats,
      events: await this.events(),
      own: { seat: this.seat, ...this.own, pings: this.pings },
      seed: hashSeed(await this.addr),
    };
  }

  /** Do whatever this seat should do now. Returns true if it acted. */
  async step(): Promise<boolean> {
    const phase = PHASES[Number(await this.t.phase())];
    if (phase === "bidding" && Number(await this.t.toAct()) === this.seat) return this.act();
    if (phase === "sides") {
      const inSides = [...(await this.t.sidesOf())][this.seat];
      const info = await this.t.seatInfo(this.seat);
      if (!(await this.t.swept()) && Number(await this.t.caller()) === this.seat) {
        await send(() => this.t.connect(this.signer).sweep());
        this.log("swept the lane");
        return true;
      }
      if (inSides && !info.sideSealed) {
        const view = tableFromChain(await this.snapshot());
        const side = decideSide(view, this.seat, POLICIES[this.policy]);
        const e = await this.enc([side]);
        await send(() => this.t.connect(this.signer).sealSide(e.handles[0], e.inputProof));
        this.log(`sealed a side`);
        return true;
      }
    }
    if (phase === "awaiting" && Number(await this.t.caller()) === this.seat) {
      const handles: string[] = [...(await this.t.publishedHandles())];
      const pub: any = await retry(() => hre.fhevm.publicDecrypt(handles));
      await send(() => this.t.connect(this.signer).finalize(pub.abiEncodedClearValues, pub.decryptionProof));
      this.log(`relayed the verdict: ${pub.clearValues[handles[0]] ? "PASS" : "SEIZED"}`);
      return true;
    }
    if (phase === "finished") {
      const info = await this.t.seatInfo(this.seat);
      if (info.settled) return false;
      const rc = await send(() => this.t.connect(this.signer).settle(this.seat));
      const ev = rc.logs.map((l: any) => { try { return this.t.interface.parseLog(l); } catch { return null; } }).find((x: any) => x?.name === "SettleRequested");
      const pub: any = await retry(() => hre.fhevm.publicDecrypt([ev.args.doneHandle, ev.args.findsHandle]));
      await send(() => this.t.connect(this.signer).recordSettle(this.seat, pub.abiEncodedClearValues, pub.decryptionProof));
      this.log(`settled: order ${pub.clearValues[ev.args.doneHandle] ? "done" : "not done"}`);
      return true;
    }
    return false;
  }

  private async act(): Promise<boolean> {
    let view = tableFromChain(await this.snapshot());
    const pol = POLICIES[this.policy];
    let acts = decide(view, this.seat, { policy: pol });
    if (acts[0]?.type === "ping") {
      const p = acts[0] as any;
      const e = await this.enc([p.lane]);
      await send(() => this.t.connect(this.signer).ping(p.target, e.handles[0], e.inputProof));
      const h = await this.t.seatHandles(this.seat);
      const count = await this.dec(h.pingAnswer);
      this.pings.push({ target: p.target, lane: p.lane, count });
      this.log(`pinged seat ${p.target}: ${count}`);
      view = tableFromChain(await this.snapshot());
      acts = decide(view, this.seat, { policy: { ...pol, pingWhenUnsure: false } });
    }
    const a: any = acts.find((x: any) => x.type === "bid" || x.type === "call");
    const surrender = a.surrender ?? 255;
    const moves = (a.moves ?? []).slice(0, 2).map((m: any) => [m.boat, m.dirs[0] ?? 0, m.dirs[1] ?? 0]);
    const hasBid = await this.t.hasBid();
    if (moves.length === 2) {
      const e0 = await this.enc(moves[0]);
      await send(() => this.t.connect(this.signer).moveFirst(surrender, e0.handles.slice(0, 3), e0.inputProof));
    }
    const m = moves.length ? moves[moves.length - 1] : [4, 0, 0];
    if (a.type === "bid") {
      if (!hasBid) await send(() => this.t.connect(this.signer).bid(a.q, a.lane, surrender, [ZERO32, ZERO32, ZERO32], "0x"));
      else {
        const e = await this.enc(m);
        await send(() => this.t.connect(this.signer).bid(a.q, a.lane, surrender, e.handles.slice(0, 3), e.inputProof));
      }
      this.log(`bid ${a.q} in lane ${"ABCD1234"[a.lane]}${moves.length ? ` with ${moves.length} move(s)` : ""}`);
    } else {
      const e = await this.enc(m);
      await send(() => this.t.connect(this.signer).challenge(surrender, e.handles.slice(0, 3), e.inputProof));
      this.log(`called`);
      await send(() => this.t.connect(this.signer).sweep());
    }
    if (moves.length) await this.refreshOwn();
    return true;
  }
}

/** Plays every bot seat of a table until it is finished and settled. */
export async function playTable(t: any, bots: BotSeat[], opts: { pollMs?: number; maxIdle?: number } = {}) {
  let idle = 0;
  for (;;) {
    let acted = false;
    for (const b of bots) acted = (await b.step()) || acted;
    const phase = PHASES[Number(await t.phase())];
    if (phase === "finished") {
      let all = true;
      for (const b of bots) all = all && (await t.seatInfo(b.seat)).settled;
      if (all) return;
    }
    if (!acted) {
      idle++;
      if (idle > (opts.maxIdle ?? 200)) throw new Error(`table stalled in phase ${phase}`);
      await sleep(opts.pollMs ?? (live() ? 4000 : 0));
    } else idle = 0;
  }
}
