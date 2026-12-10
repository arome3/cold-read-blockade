// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint16, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// Spike: every FHE pattern Blockade needs, so each can be costed in HCU.
/// Rows and columns are stored 1..4 so a step up from row 1 never underflows.
contract Spike is ZamaEthereumConfig {
    uint8 constant BOATS = 16; // 4 seats x 4 boats
    euint8[BOATS] public row;
    euint8[BOATS] public col;
    ebool public lastVerdict;
    bool public verdictKnown;
    bool public verdictValue;
    euint8 public lastClassOrder;
    euint8 public lastError;

    function _set(uint8 i, euint8 r, euint8 c) internal {
        row[i] = r;
        col[i] = c;
        FHE.allowThis(r);
        FHE.allowThis(c);
        FHE.allow(r, msg.sender);
        FHE.allow(c, msg.sender);
    }

    /// One seat places four boats: eight encrypted values sharing one proof.
    function place(uint8 seat, externalEuint8[8] calldata rc, bytes calldata proof) external {
        for (uint8 b = 0; b < 4; b++) {
            euint8 r = FHE.min(FHE.max(FHE.fromExternal(rc[b * 2], proof), 1), 4);
            euint8 c = FHE.min(FHE.max(FHE.fromExternal(rc[b * 2 + 1], proof), 1), 4);
            _set(seat * 4 + b, r, c);
        }
    }

    /// Hidden move: encrypted boat index (0..3) and direction (0 stay, 1 up, 2 down, 3 left, 4 right).
    function move(uint8 seat, externalEuint8 idxIn, externalEuint8 dirIn, bytes calldata proof) public {
        _move(seat, FHE.fromExternal(idxIn, proof), FHE.fromExternal(dirIn, proof));
    }

    function _move(uint8 seat, euint8 idx, euint8 dir) internal {
        euint8 up = FHE.asEuint8(FHE.eq(dir, 1));
        euint8 down = FHE.asEuint8(FHE.eq(dir, 2));
        euint8 left = FHE.asEuint8(FHE.eq(dir, 3));
        euint8 right = FHE.asEuint8(FHE.eq(dir, 4));
        // an out-of-range direction or index is an encrypted error, never a revert
        lastError = FHE.asEuint8(FHE.or(FHE.gt(dir, 4), FHE.gt(idx, 3)));
        FHE.allowThis(lastError);
        FHE.allow(lastError, msg.sender);
        for (uint8 b = 0; b < 4; b++) {
            uint8 i = seat * 4 + b;
            ebool me = FHE.eq(idx, b);
            euint8 nr = FHE.min(FHE.max(FHE.sub(FHE.add(row[i], down), up), 1), 4);
            euint8 nc = FHE.min(FHE.max(FHE.sub(FHE.add(col[i], right), left), 1), 4);
            _set(i, FHE.select(me, nr, row[i]), FHE.select(me, nc, col[i]));
        }
    }

    /// Count hulls in a row with FHE.sum, compare with the bid, request a public decryption.
    function callSum(uint8 seat, externalEuint8 idxIn, externalEuint8 dirIn, bytes calldata proof, uint8 lane, uint8 bid)
        external
    {
        _move(seat, FHE.fromExternal(idxIn, proof), FHE.fromExternal(dirIn, proof));
        euint8[] memory hits = new euint8[](BOATS);
        for (uint8 i = 0; i < BOATS; i++) hits[i] = FHE.asEuint8(FHE.eq(row[i], lane));
        _verdict(FHE.ge(FHE.sum(hits), bid));
    }

    /// Same count with chained add, to compare costs.
    function callAdd(uint8 lane, uint8 bid) external {
        euint8 total = FHE.asEuint8(FHE.eq(row[0], lane));
        for (uint8 i = 1; i < BOATS; i++) total = FHE.add(total, FHE.asEuint8(FHE.eq(row[i], lane)));
        _verdict(FHE.ge(total, bid));
    }

    function _verdict(ebool v) internal {
        lastVerdict = v;
        verdictKnown = false;
        FHE.allowThis(v);
        FHE.makePubliclyDecryptable(v);
    }

    /// Anyone relays the KMS-signed result; the contract checks the signatures.
    function finalize(bool result, bytes calldata decryptionProof) external {
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = ebool.unwrap(lastVerdict);
        FHE.checkSignatures(handles, abi.encode(result), decryptionProof);
        verdictKnown = true;
        verdictValue = result;
    }

    /// Ping: is any of the other seats' boats in this row? Readable by the pinger only.
    ebool public lastPing;

    function ping(uint8 seat, uint8 lane) external {
        euint8[] memory others = new euint8[](12);
        uint8 k = 0;
        for (uint8 i = 0; i < BOATS; i++) {
            if (i / 4 == seat) continue;
            others[k++] = row[i];
        }
        lastPing = FHE.isIn(FHE.asEuint8(lane), others);
        FHE.allowThis(lastPing);
        FHE.allow(lastPing, msg.sender);
    }

    /// Class shuffle: one of 24 orderings, drawn from [0,32) with the top 8 folded by a second draw.
    function shuffle() external {
        euint8 a = FHE.randEuint8(32);
        euint8 b = FHE.randEuint8(8);
        euint8 folded = FHE.add(b, 16); // 16..23
        lastClassOrder = FHE.select(FHE.lt(a, 24), a, folded);
        FHE.allowThis(lastClassOrder);
        FHE.allow(lastClassOrder, msg.sender);
    }

    /// Near-uniform shuffle: a 16-bit draw reduced mod 24 (bias under 0.04%).
    function shuffleRem() external {
        euint16 a = FHE.randEuint16();
        lastClassOrder = FHE.asEuint8(FHE.rem(a, 24));
        FHE.allowThis(lastClassOrder);
        FHE.allow(lastClassOrder, msg.sender);
    }

    /// Cheaper hidden move: gather the chosen boat, move it once, write back with select.
    function move2(uint8 seat, externalEuint8 idxIn, externalEuint8 dirIn, bytes calldata proof) external {
        euint8 idx = FHE.fromExternal(idxIn, proof);
        euint8 dir = FHE.fromExternal(dirIn, proof);
        ebool[4] memory me;
        euint8[] memory rs = new euint8[](4);
        euint8[] memory cs = new euint8[](4);
        euint8 zero = FHE.asEuint8(0);
        for (uint8 b = 0; b < 4; b++) {
            uint8 i = seat * 4 + b;
            me[b] = FHE.eq(idx, b);
            rs[b] = FHE.select(me[b], row[i], zero);
            cs[b] = FHE.select(me[b], col[i], zero);
        }
        euint8 r = FHE.sum(rs);
        euint8 c = FHE.sum(cs);
        euint8 up = FHE.asEuint8(FHE.eq(dir, 1));
        euint8 down = FHE.asEuint8(FHE.eq(dir, 2));
        euint8 left = FHE.asEuint8(FHE.eq(dir, 3));
        euint8 right = FHE.asEuint8(FHE.eq(dir, 4));
        euint8 nr = FHE.min(FHE.max(FHE.sub(FHE.add(r, down), up), 1), 4);
        euint8 nc = FHE.min(FHE.max(FHE.sub(FHE.add(c, right), left), 1), 4);
        lastError = FHE.asEuint8(FHE.or(FHE.gt(dir, 4), FHE.gt(idx, 3)));
        FHE.allowThis(lastError);
        FHE.allow(lastError, msg.sender);
        for (uint8 b = 0; b < 4; b++) {
            uint8 i = seat * 4 + b;
            _set(i, FHE.select(me[b], nr, row[i]), FHE.select(me[b], nc, col[i]));
        }
    }
}
