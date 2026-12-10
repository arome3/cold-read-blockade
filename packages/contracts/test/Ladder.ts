import { expect } from "chai";
import * as fs from "fs";
import * as hre from "hardhat";
import { createPublicClient, custom, toHex } from "viem";
import { hardhat } from "viem/chains";
import { computeLadder, encodeLadder, latestLadder } from "@blockade/ladder";
import { BotSeat, playTable } from "../scripts/lib/botseat";
import { tableAbi, testFactory } from "./lib/table";

const realOut = fs.readFileSync(__dirname + "/fixtures/tdx-dcap-output.hex", "utf8").trim();
function attestedOutput(who: string, policy: string, n: number, hash: string) {
  const b = Buffer.from(realOut.slice(2), "hex");
  const c = hre.ethers.AbiCoder.defaultAbiCoder();
  Buffer.from(hre.ethers.keccak256(c.encode(["address", "bytes32", "bytes32"], [who, policy, hash])).slice(2), "hex").copy(b, 13 + 520);
  Buffer.from(hre.ethers.zeroPadValue(hre.ethers.toBeHex(n), 32).slice(2), "hex").copy(b, 13 + 552);
  return "0x" + b.toString("hex");
}
const fails = async (p: Promise<any>, err: string, c: any) => {
  try {
    await (await p).wait();
  } catch (e: any) {
    const data = e?.data ?? e?.error?.data ?? e?.info?.error?.data;
    expect(data ? c.interface.parseError(data)?.name : String(e?.message)).to.match(new RegExp(err));
    return;
  }
  expect.fail(`expected ${err}`);
};

describe("Ladder: ranked tables and published ratings", function () {
  let s: any[];
  let ladder: any;
  let arena: any;
  let places: any;
  const pc = createPublicClient({ chain: hardhat, transport: custom({ request: (a: any) => hre.network.provider.request(a) }) });
  const policy = hre.ethers.id("house policy");

  async function rankedTable(players: any[], seed: number, styles = ["clerk", "fence", "colonel"]) {
    const rc = await (await ladder.connect(players[0]).openRanked(players.length)).wait();
    const addr = rc.logs.map((l: any) => { try { return ladder.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "RankedOpened").args.table;
    const t = new hre.ethers.Contract(addr, await tableAbi(), s[0]);
    const bots = players.map((p, k) => new BotSeat(t, p, { policy: styles[k % styles.length], seed: seed + k }));
    for (const b of bots) await b.join();
    await (await t.start()).wait();
    await playTable(t, bots);
    return addr;
  }

  before(async function () {
    s = await hre.ethers.getSigners();
    const factory = await testFactory();
    const dcap = await (await hre.ethers.getContractFactory("MockDcap")).deploy();
    arena = await (await hre.ethers.getContractFactory("Arena")).deploy(await dcap.getAddress(), await factory.getAddress());
    ladder = await (await hre.ethers.getContractFactory("Ladder")).deploy(await factory.getAddress());
    places = {
      ladder: await ladder.getAddress(),
      arena: await arena.getAddress(),
      ladderBlock: 0n,
      arenaBlock: 0n,
      abi: { ladder: (await hre.artifacts.readArtifact("Ladder")).abi, arena: (await hre.artifacts.readArtifact("Arena")).abi, table: await tableAbi() },
    };
    // seat 5 is a house bot: attested, with its release listed; seat 6 only says it is a bot
    const q = toHex("quote-house");
    const n = await hre.ethers.provider.getBlockNumber();
    await (await dcap.set(q, attestedOutput(s[5].address, policy, n, (await hre.ethers.provider.getBlock(n))!.hash!))).wait();
    await (await arena.connect(s[5]).registerAttested(q, "House The Fence", policy, n)).wait();
    const [bot] = await arena.botOf(s[5].address);
    await (await arena.setRelease(bot.measurement, hre.ethers.id("compose"), policy, "", true)).wait();
    await (await arena.connect(s[6]).registerOpen("someone's script")).wait();
  });

  it("opens ranked tables only with the standard rules", async function () {
    await fails(ladder.openRanked(5), "BadSeats", ladder);
    const st = await ladder.standardSettings(3);
    expect([Number(st.seats), Number(st.coves), st.sides, st.orders, st.crew]).to.deep.eq([3, 2, true, true, false]);
  });

  it("a ranked table is dealt by the chain: whoever opens it cannot preset it, and no seat has a bonus", async function () {
    const rc = await (await ladder.connect(s[1]).openRanked(3)).wait();
    const addr = rc.logs.map((l: any) => { try { return ladder.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "RankedOpened").args.table;
    const t = new hre.ethers.Contract(addr, await tableAbi(), s[1]);
    expect(await t.creator()).to.eq(await ladder.getAddress());
    expect(await t.presetDone()).to.eq(false);
    for (let i = 0; i < 3; i++) expect(Number((await t.seatInfo(i)).mods.extraPings)).to.eq(0);
    let preset = true;
    try {
      await (await t.presetSecrets(Array(14).fill(hre.ethers.ZeroHash), "0x")).wait();
    } catch {
      preset = false;
    }
    expect(preset, "the opener preset a ranked table").to.eq(false);
  });

  it("rates finished ranked tables of players and house bots, skips tables with other bots, and anyone gets the same file", async function () {
    this.timeout(1_800_000);
    const a = await rankedTable([s[1], s[2], s[3]], 4100);
    const b = await rankedTable([s[1], s[5], s[3]], 4200);
    const c = await rankedTable([s[2], s[6], s[3]], 4300);
    const cutoff = await pc.getBlockNumber();
    const f = await computeLadder(pc as any, 20500, cutoff, places);
    expect(f.games.map((g) => g.table)).to.have.members([a, b]);
    expect(f.skipped.map((x) => x.table)).to.deep.eq([c]);
    expect(f.players.length).to.eq(4);
    expect(f.players.find((p) => p.address === s[5].address)?.house).to.eq("House The Fence");
    expect(f.players.reduce((n, p) => n + p.games, 0)).to.eq(6);
    for (const g of f.games) expect(g.places.some((p) => p.place === 1)).to.eq(true);
    for (let i = 1; i < f.players.length; i++) expect(f.players[i - 1].score).to.be.gte(f.players[i].score);
    // the same blocks give the same bytes, whoever computes them
    const again = await computeLadder(pc as any, 20500, cutoff, places);
    expect(encodeLadder(again)).to.eq(encodeLadder(f));

    await (await ladder.publish(20500, cutoff, encodeLadder(f))).wait();
    const pub = await latestLadder(pc as any, places);
    expect(pub?.matches).to.eq(true);
    expect(pub?.file.players.length).to.eq(4);
    await fails(ladder.publish(20500, cutoff, "0x"), "OldDay", ladder);
    await fails(ladder.connect(s[1]).publish(20501, cutoff, "0x"), "NotRater", ladder);
    await fails(ladder.publish(20501, 10n ** 9n, "0x"), "FutureCutoff", ladder);
  });
});
