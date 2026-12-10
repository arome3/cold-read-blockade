import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import * as hre from "hardhat";
import { BotSeat, playTable } from "../scripts/lib/botseat";
import { defaultSettings, deployTable, retry, tableAbi, testFactory } from "./lib/table";

const until = () => Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
async function balance(token: any, who: any) {
  const h = await token.confidentialBalanceOf(who.address);
  if (/^0x0+$/.test(h)) return 0;
  return Number(await hre.fhevm.userDecryptEuint(FhevmType.euint64, h, await token.getAddress(), who));
}
async function enc64(contract: any, who: any, v: number) {
  const i = hre.fhevm.createEncryptedInput(await contract.getAddress(), who.address);
  i.add64(v);
  return i.encrypt();
}
const rejects = async (p: Promise<any>, why: string) => {
  let ok = false;
  try {
    await (await p).wait();
    ok = true;
  } catch {}
  expect(ok, why).to.eq(false);
};

describe("Economy: salvage, the Market and the Lobby", function () {
  let s: any[];
  let factory: any;
  let salvage: any;
  before(async function () {
    s = await hre.ethers.getSigners();
    factory = await testFactory();
    salvage = await (await hre.ethers.getContractFactory("Salvage")).deploy(await factory.getAddress());
    await salvage.waitForDeployment();
  });

  it("seats claim the salvage they earned at a finished table, once", async function () {
    const t = await deployTable(defaultSettings({ seats: 3, coves: 2, reefs: 1, sides: true, orders: true }), undefined, true);
    const bots = ["clerk", "fence", "colonel"].map((p, k) => new BotSeat(t, s[k + 1], { policy: p, seed: 900 + k }));
    for (const b of bots) await b.join();
    await (await t.start()).wait();
    await playTable(t, bots);
    for (const b of bots) {
      const earned = Number((await t.seatInfo(b.seat)).salvage);
      await (await salvage.connect(s[b.seat + 1]).claimTable(await t.getAddress())).wait();
      expect(await balance(salvage, s[b.seat + 1])).to.eq(Math.max(0, earned));
      await rejects(salvage.connect(s[b.seat + 1]).claimTable(await t.getAddress()), "claimed twice");
    }
  });

  it("a sealed-bid auction opens only the winner and the price; losers are refunded", async function () {
    const market = await (await hre.ethers.getContractFactory("Market")).deploy(await salvage.getAddress());
    await market.waitForDeployment();
    await (await salvage.setMinter(s[0].address, true)).wait();
    const bidders = [s[5], s[6], s[7]];
    for (const b of bidders) {
      await (await salvage.mint(b.address, 10)).wait();
      await (await salvage.connect(b).setOperator(await market.getAddress(), until())).wait();
    }
    await (await market.list("refit", 2, 600, hre.ethers.ZeroAddress)).wait();
    const bids = [5, 9, 50]; // the last is more than its bidder holds: nothing moves, it cannot win
    for (const [i, b] of bidders.entries()) {
      const e = await enc64(market, b, bids[i]);
      await (await market.connect(b).bid(0, e.handles[0], e.inputProof)).wait();
    }
    await rejects(market.close(0), "still open");
    await hre.network.provider.send("evm_increaseTime", [601]);
    await hre.network.provider.send("evm_mine", []);
    const rc = await (await market.close(0)).wait();
    const ev = rc.logs.map((l: any) => market.interface.parseLog(l)).find((e: any) => e?.name === "Closing");
    const pub: any = await retry(() => hre.fhevm.publicDecrypt([ev.args.bestHandle, ev.args.indexHandle]));
    await (await market.settle(0, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
    const lot = await market.lot(0);
    expect(lot.winner).to.eq(bidders[1].address);
    expect(Number(lot.price)).to.eq(9);
    await (await market.connect(bidders[0]).refund(0)).wait();
    await (await market.connect(bidders[2]).refund(0)).wait();
    expect(await balance(salvage, bidders[0])).to.eq(10);
    expect(await balance(salvage, bidders[1])).to.eq(1);
    expect(await balance(salvage, bidders[2])).to.eq(10);
    await rejects(market.connect(bidders[1]).refund(0), "the winner has no refund");
  });

  describe("Lobby", function () {
    let lobby: any;
    let token: any;
    before(async function () {
      token = await (await hre.ethers.getContractFactory("TestToken")).deploy();
      await token.waitForDeployment();
      lobby = await (await hre.ethers.getContractFactory("Lobby")).deploy(await factory.getAddress(), await token.getAddress(), defaultSettings({ seats: 2, sides: true, orders: true, coves: 1, reefs: 1 }));
      await lobby.waitForDeployment();
    });
    const tableOf = async (id: number) => new hre.ethers.Contract((await lobby.game(id)).table, await tableAbi(), s[0]);

    it("invites reserve the table for the named players", async function () {
      await (await lobby.connect(s[1]).openInvite(defaultSettings({ seats: 2 }), [s[1].address, s[2].address], 0)).wait();
      const t = await tableOf(0);
      expect(await t.restricted()).to.eq(true);
      expect(await t.allowedPlayer(s[2].address)).to.eq(true);
      const stranger = new BotSeat(t, s[9]);
      let joined = true;
      try {
        await stranger.join();
      } catch {
        joined = false;
      }
      expect(joined, "an uninvited player cannot sit").to.eq(false);
      await new BotSeat(t, s[1]).join();
      await new BotSeat(t, s[2]).join();
      expect(Number(await t.joined())).to.eq(2);
    });

    it("a Lobby table is dealt by the chain: the host cannot preset its secrets and no seat has a bonus", async function () {
      await (await lobby.connect(s[1]).openInvite(defaultSettings({ seats: 2, coves: 1, reefs: 1, orders: true }), [s[1].address, s[2].address], 0)).wait();
      const id = Number(await lobby.gameCount()) - 1;
      const t = await tableOf(id);
      expect(await t.creator()).to.eq(await lobby.getAddress());
      expect(await t.presetDone()).to.eq(false);
      for (let i = 0; i < 2; i++) {
        const m = (await t.seatInfo(i)).mods;
        expect([m.freeExtraMove, m.pingEveryRound, Number(m.extraPings)]).to.deep.eq([false, false, 0]);
      }
      // the host (and anyone else) is not the creator, so presetSecrets is refused, before and after seats fill
      const zero = Array(14).fill(hre.ethers.ZeroHash);
      await rejects(t.connect(s[1]).presetSecrets(zero, "0x"), "the host preset a Lobby table");
      await new BotSeat(t, s[1]).join();
      await new BotSeat(t, s[2]).join();
      await rejects(t.connect(s[1]).presetSecrets(zero, "0x"), "the host preset a Lobby table after seating");
      await (await t.start()).wait();
      expect(await t.presetDone()).to.eq(false);
    });

    it("quick match opens a table when the queue fills", async function () {
      await (await lobby.connect(s[3]).queue(2)).wait();
      expect([...(await lobby.waiting(2))]).to.deep.eq([s[3].address]);
      const rc = await (await lobby.connect(s[4]).queue(2)).wait();
      const ev = rc.logs.map((l: any) => { try { return lobby.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "Matched");
      expect([...ev.args.players]).to.deep.eq([s[3].address, s[4].address]);
      expect([...(await lobby.waiting(2))]).to.deep.eq([]);
    });

    it("an ante table takes stakes, reserves seats, and pays the winner after 95 blocks", async function () {
      const ante = 100;
      const id = Number(await lobby.gameCount());
      await (await lobby.connect(s[5]).openInvite(defaultSettings({ seats: 2, sides: true, orders: true }), [], ante)).wait();
      const t = await tableOf(id);
      const players = [s[5], s[6]];
      for (const p of players) {
        await (await token.mint(p.address, 250)).wait();
        await (await token.connect(p).setOperator(await lobby.getAddress(), until())).wait();
        const rc = await (await lobby.connect(p).payAnte(id)).wait();
        const ev = rc.logs.map((l: any) => { try { return lobby.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "AntePending");
        const pub: any = await retry(() => hre.fhevm.publicDecrypt([ev.args.okHandle]));
        await (await lobby.confirmAnte(id, p.address, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
        expect(await lobby.anteConfirmed(id, p.address)).to.eq(true);
        expect(await balance(token, p)).to.eq(150);
      }
      // a player who cannot cover the ante moves nothing and gets no seat
      const poor = s[7];
      await (await token.connect(poor).setOperator(await lobby.getAddress(), until())).wait();
      const rc = await (await lobby.connect(poor).payAnte(id)).wait();
      const ev = rc.logs.map((l: any) => { try { return lobby.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "AntePending");
      const pub: any = await retry(() => hre.fhevm.publicDecrypt([ev.args.okHandle]));
      await (await lobby.confirmAnte(id, poor.address, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
      expect(await t.allowedPlayer(poor.address)).to.eq(false);

      const bots = players.map((p, k) => new BotSeat(t, p, { policy: ["fence", "colonel"][k], seed: 77 + k }));
      for (const b of bots) await b.join();
      await (await t.start()).wait();
      await playTable(t, bots);
      await rejects(lobby.payOut(id), "too early: the reorg wait");
      await hre.network.provider.send("hardhat_mine", ["0x60"]);
      await (await lobby.payOut(id)).wait();
      const team = Number(await t.winnerTeam());
      const winner = players.find((p, k) => 100 + bots[k].seat === team)!;
      const loser = players.find((p) => p !== winner)!;
      expect(await balance(token, winner)).to.eq(350);
      expect(await balance(token, loser)).to.eq(150);
      await rejects(lobby.payOut(id), "paid twice");
    });

    it("a stake past the last seat goes straight back, and a table that never starts is called off with every stake returned", async function () {
      const ante = 40;
      const id = Number(await lobby.gameCount());
      await (await lobby.connect(s[5]).openInvite(defaultSettings({ seats: 2 }), [], ante)).wait();
      const stakeOne = async (p: any) => {
        const rc = await (await lobby.connect(p).payAnte(id)).wait();
        const ev = rc.logs.map((l: any) => { try { return lobby.interface.parseLog(l); } catch { return null; } }).find((e: any) => e?.name === "AntePending");
        const pub: any = await retry(() => hre.fhevm.publicDecrypt([ev.args.okHandle]));
        return (await lobby.confirmAnte(id, p.address, pub.abiEncodedClearValues, pub.decryptionProof)).wait();
      };
      const ps = [s[10], s[11], s[12]];
      const start: number[] = [];
      for (const p of ps) {
        await (await token.mint(p.address, 100)).wait();
        await (await token.connect(p).setOperator(await lobby.getAddress(), until())).wait();
        start.push(await balance(token, p));
      }
      await stakeOne(ps[0]);
      await stakeOne(ps[1]);
      const late = await stakeOne(ps[2]);
      expect(late.logs.some((l: any) => { try { return lobby.interface.parseLog(l)?.name === "AnteRefunded"; } catch { return false; } })).to.eq(true);
      expect(await lobby.anteConfirmed(id, ps[2].address)).to.eq(false);
      expect(await balance(token, ps[2])).to.eq(start[2]);
      // nobody sits; the table is called off a day later
      await rejects(lobby.cancel(id), "too early to call off");
      await hre.network.provider.send("hardhat_mine", ["0x1c21"]);
      await (await lobby.cancel(id)).wait();
      expect(await balance(token, ps[0])).to.eq(start[0]);
      expect(await balance(token, ps[1])).to.eq(start[1]);
      await rejects(lobby.cancel(id), "called off twice");
    });
  });
});
