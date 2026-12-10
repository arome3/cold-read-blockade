import { expect } from "chai";
import * as hre from "hardhat";

describe("VoyageBook: voyages recorded with their transcripts", function () {
  it("keeps each player's best run per day, accepts dailies only for today or yesterday, and logs every run", async function () {
    const [a, b] = await hre.ethers.getSigners();
    const book = await (await hre.ethers.getContractFactory("VoyageBook")).deploy();
    const now = (await hre.ethers.provider.getBlock("latest"))!.timestamp;
    const today = Math.floor(now / 86400) + 1; // the next block may cross midnight; use a safe day below
    const day = Math.floor((now + 30) / 86400);
    const tr = (s: string) => hre.ethers.toUtf8Bytes(JSON.stringify({ version: 1, s }));
    await (await book.connect(a).record(day, 7, 300, 2, tr("first"))).wait();
    await (await book.connect(a).record(day, 7, 1040, 1, tr("better"))).wait();
    await (await book.connect(a).record(day, 7, 500, 2, tr("worse"))).wait();
    const best = await book.bestOf(day, a.address);
    expect(Number(best.score)).to.eq(1040);
    expect(best.transcript).to.eq(hre.ethers.keccak256(tr("better")));
    expect(Number(await book.runs())).to.eq(3);
    await (await book.connect(b).record(0, 99, 120, 2, tr("free run"))).wait();
    expect(Number((await book.bestOf(0, b.address)).score)).to.eq(120);
    for (const [args, why] of [
      [[day - 3, 7, 1, 2, tr("old")], "an old daily"],
      [[today + 5, 7, 1, 2, tr("future")], "a future daily"],
      [[day, 7, 1, 3, tr("x")], "a bad status"],
      [[day, 7, 1, 1, "0x"], "an empty transcript"],
    ] as const) {
      let ok = true;
      try {
        await (await (book.connect(a) as any).record(...args)).wait();
      } catch {
        ok = false;
      }
      expect(ok, why).to.eq(false);
    }
  });
});
