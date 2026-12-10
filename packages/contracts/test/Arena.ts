import { expect } from "chai";
import * as fs from "fs";
import * as hre from "hardhat";
import { testFactory } from "./lib/table";

// A real Intel TDX quote from a Phala Cloud machine and Automata's parsed output for it (verified on Sepolia).
const realOut = fs.readFileSync(__dirname + "/fixtures/tdx-dcap-output.hex", "utf8").trim();
const BODY = 13;
const RD = BODY + 520;

/** A recent block to anchor a quote to, and the report data a bot would put in it. */
async function anchor(back = 0) {
  const n = (await hre.ethers.provider.getBlockNumber()) - back;
  return { n, hash: (await hre.ethers.provider.getBlock(n))!.hash! };
}
function reportData(who: string, policy: string, a: { n: number; hash: string }) {
  const c = hre.ethers.AbiCoder.defaultAbiCoder();
  return [hre.ethers.keccak256(c.encode(["address", "bytes32", "bytes32"], [who, policy, a.hash])), hre.ethers.zeroPadValue(hre.ethers.toBeHex(a.n), 32)];
}
/** The real output, with its report data bound to (who, policy, anchor) and optional patches. */
function output(who: string, policy: string, a: { n: number; hash: string }, patch: (b: Buffer) => void = () => {}) {
  const b = Buffer.from(realOut.slice(2), "hex");
  const [w0, w1] = reportData(who, policy, a);
  Buffer.from(w0.slice(2), "hex").copy(b, RD);
  Buffer.from(w1.slice(2), "hex").copy(b, RD + 32);
  patch(b);
  return "0x" + b.toString("hex");
}
const fails = async (p: Promise<any>, err: string, c: any) => {
  try {
    await (await p).wait();
  } catch (e: any) {
    const data = e?.data ?? e?.error?.data ?? e?.info?.error?.data;
    const name = data ? c.interface.parseError(data)?.name : undefined;
    expect(name ?? String(e?.message), "revert reason").to.match(new RegExp(err));
    return;
  }
  expect.fail(`expected ${err}`);
};

describe("Arena: bots and their trust labels", function () {
  let s: any[];
  let arena: any;
  let dcap: any;
  let factory: any;
  const policy = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("house-bot policy v1"));
  let n = 0;
  async function quoteFor(out: string) {
    const q = hre.ethers.hexlify(hre.ethers.toUtf8Bytes(`quote-${n++}`));
    await (await dcap.set(q, out)).wait();
    return q;
  }
  before(async function () {
    s = await hre.ethers.getSigners();
    factory = await testFactory();
    dcap = await (await hre.ethers.getContractFactory("MockDcap")).deploy();
    arena = await (await hre.ethers.getContractFactory("Arena")).deploy(await dcap.getAddress(), await factory.getAddress());
  });

  it("open and committed bots label themselves", async function () {
    await (await arena.connect(s[1]).registerOpen("plain")).wait();
    await (await arena.connect(s[2]).registerCommitted("hashed", policy)).wait();
    expect(Number(await arena.trustOf(s[1].address))).to.eq(1);
    expect(Number(await arena.trustOf(s[2].address))).to.eq(2);
    expect(Number(await arena.trustOf(s[9].address))).to.eq(0);
  });

  it("a verified TDX quote bound to the bot's key and policy makes it attested, then house once its release is listed", async function () {
    const a3 = await anchor();
    const out = output(s[3].address, policy, a3);
    await (await arena.connect(s[3]).registerAttested(await quoteFor(out), "house-1", policy, a3.n)).wait();
    expect(Number(await arena.trustOf(s[3].address))).to.eq(3);
    const m = await arena.measurementOf(out);
    await (await arena.setRelease(m, hre.ethers.id("compose"), policy, "github:cold-read-blockade/apps/housebot", true)).wait();
    expect(Number(await arena.trustOf(s[3].address))).to.eq(4);
    const [bot] = await arena.botOf(s[3].address);
    expect(bot.measurement).to.eq(m);
    expect(Number(bot.tcbStatus)).to.eq(0);
    // withdrawing the release drops it back to attested
    await (await arena.setRelease(m, hre.ethers.id("compose"), policy, "", false)).wait();
    expect(Number(await arena.trustOf(s[3].address))).to.eq(3);
    await (await arena.setRelease(m, hre.ethers.id("compose"), policy, "", true)).wait();
    // a release for other code does not make it house
    const a7 = await anchor();
    const other = output(s[7].address, hre.ethers.id("other policy"), a7);
    await (await arena.connect(s[7]).registerAttested(await quoteFor(other), "other", hre.ethers.id("other policy"), a7.n)).wait();
    expect(Number(await arena.trustOf(s[7].address))).to.eq(3);
  });

  it("refuses a quote bound to another key, policy or block, a stale anchor, a debug machine, a revoked TCB, a non-TDX quote or an unverifiable one", async function () {
    const a = await anchor();
    const reg = (out: string, name: string, pol = policy, n = a.n) => quoteFor(out).then((q) => arena.connect(s[4]).registerAttested(q, name, pol, n));
    await fails(reg(output(s[3].address, policy, a), "thief"), "WrongBinding", arena);
    await fails(reg(output(s[4].address, policy, a), "liar", hre.ethers.id("other")), "WrongBinding", arena);
    const older = await anchor(1);
    await fails(reg(output(s[4].address, policy, older), "other block"), "WrongBinding", arena);
    await fails(reg(output(s[4].address, policy, a), "future", policy, a.n + 50), "StaleQuote", arena);
    await fails(reg(output(s[4].address, policy, a, (b) => (b[BODY + 120] |= 1)), "debug"), "DebugMachine", arena);
    await fails(reg(output(s[4].address, policy, a, (b) => (b[6] = 6)), "revoked"), "TcbTooOld", arena);
    await fails(reg(output(s[4].address, policy, a, (b) => (b[2] = 0)), "sgx"), "NotTdx", arena);
    await fails(arena.connect(s[4]).registerAttested("0x1234", "junk", policy, a.n), "BadQuote", arena);
    // the real, unmodified quote binds the probe key's address, not this bot and block
    await fails(reg(realOut, "probe"), "WrongBinding", arena);
    // a quote more than 256 blocks old can never be used again
    const good = output(s[4].address, policy, a);
    const q = await quoteFor(good);
    await hre.network.provider.send("hardhat_mine", ["0x110"]);
    await fails(arena.connect(s[4]).registerAttested(q, "replay", policy, a.n), "StaleQuote", arena);
  });

  it("attestations expire back to committed", async function () {
    await hre.network.provider.send("evm_increaseTime", [8 * 24 * 3600]);
    await hre.network.provider.send("evm_mine");
    expect(Number(await arena.trustOf(s[3].address))).to.eq(2);
    const [t] = await arena.trustOfMany([s[3].address, s[1].address]).then((x: any) => [x]);
    expect(t.map(Number)).to.deep.eq([2, 1]);
  });

  it("summons only to real tables, and only the owner lists releases", async function () {
    await fails(arena.summon(s[5].address, 2, 4), "NotATable", arena);
    const tx = await factory.createTable(
      (await import("./lib/table")).defaultSettings({ seats: 3 }),
      [0, 1, 2, 3].map(() => ({ freeExtraMove: false, pingEveryRound: false, extraPings: 0 })),
    );
    const rc = await tx.wait();
    const table = rc.logs.map((l: any) => { try { return factory.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "TableCreated").args.table;
    const ev = (await (await arena.connect(s[6]).summon(table, 2, 4)).wait()).logs.map((l: any) => arena.interface.parseLog(l)).find((e: any) => e?.name === "Summoned");
    expect([ev.args.table, ev.args.by, Number(ev.args.count), Number(ev.args.trustAtLeast)]).to.deep.eq([table, s[6].address, 2, 4]);
    await fails(arena.connect(s[6]).setRelease(hre.ethers.ZeroHash, hre.ethers.ZeroHash, policy, "", true), "NotOwner", arena);
  });
});
