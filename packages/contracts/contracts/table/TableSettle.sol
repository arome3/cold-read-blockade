// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8} from "@fhevm/solidity/lib/FHE.sol";
import {TableStorage} from "./TableStorage.sol";
import {Impl} from "@fhevm/solidity/lib/Impl.sol";

/// @title End of the table: secret orders judged, finds paid, every secret opened for the audit
/// @dev Runs by delegatecall from `BlockadeTable`.
contract TableSettle is TableStorage {
    /// @notice After the table ends, judge one seat's secret order under encryption. Only "done" or "not done"
    ///         and the number of cove finds are opened. One call per seat keeps each under the HCU limit.
    function settle(uint8 s) external {
        if (phase != Phase.Finished) revert WrongPhase();
        if (s >= _settings.seats || _seats[s].settled) revert BadTarget();
        ebool done = _settings.orders ? _judge(s) : FHE.asEbool(false);
        FHE.allowThis(done);
        FHE.allow(done, _seats[s].player);
        _orderDoneEnc[s] = done;
        FHE.makePubliclyDecryptable(done);
        FHE.makePubliclyDecryptable(_finds[s]);
        emit SettleRequested(s, ebool.unwrap(done), euint8.unwrap(_finds[s]));
    }

    /// @notice Anyone relays the KMS-signed result of `settle(s)`: abi.encode(bool done, uint8 finds).
    function recordSettle(uint8 s, bytes calldata cleartexts, bytes calldata proof) external {
        if (phase != Phase.Finished || _seats[s].settled) revert WrongPhase();
        bytes32 doneH = ebool.unwrap(_orderDoneEnc[s]);
        if (doneH == bytes32(0)) revert WrongPhase();
        bytes32[] memory hs = new bytes32[](2);
        hs[0] = doneH;
        hs[1] = euint8.unwrap(_finds[s]);
        FHE.checkSignatures(hs, cleartexts, proof);
        if (cleartexts.length != 64) revert BadCleartexts();
        (bool done, uint8 finds) = abi.decode(cleartexts, (bool, uint8));
        Seat storage seat = _seats[s];
        seat.settled = true;
        seat.orderDone = done;
        seat.salvage += int16(uint16(finds)) + (done ? int16(2) : int16(0));
        emit Settled(s, done, finds, seat.salvage);
    }

    /// The eight orders, judged on the final state; the seat's encrypted order picks one.
    function _judge(uint8 s) internal returns (ebool) {
        Seat storage seat = _seats[s];
        euint8 n = _orderN[s];
        euint8 n4 = FHE.and(n, 3); // column or row, from 0
        ebool isRow = FHE.lt(n, 4);
        euint8 colWant = FHE.sub(n, 4);
        euint8 zero = FHE.asEuint8(0);

        euint8[] memory inCol = new euint8[](BOATS);
        ebool inLane = FHE.asEbool(false);
        ebool ghostRow = FHE.asEbool(false);
        for (uint8 b = 0; b < BOATS; b++) {
            if (!seat.alive[b]) {
                inCol[b] = zero;
                continue;
            }
            euint8 cell = _pos[s][b];
            inCol[b] = FHE.select(FHE.eq(FHE.and(cell, 3), n4), _hull[s][b], zero);
            inLane = FHE.or(inLane, _inLaneEnc(cell, n, isRow, colWant));
            ghostRow = FHE.or(ghostRow, FHE.and(_bit(_state[s][b], F_GHOST), FHE.eq(FHE.shr(cell, 2), n4)));
        }
        ebool[8] memory cond;
        cond[0] = FHE.ge(FHE.sum(inCol), 2); // smuggler's route
        cond[1] = FHE.not(inLane); // stay clear
        cond[2] = FHE.not(_freighterLost[s]); // keep the Freighter
        cond[3] = FHE.asEbool(seat.cleanHands); // clean hands
        cond[4] = FHE.asEbool(seat.hunter); // hunter
        cond[5] = FHE.ne(_finds[s], 0); // treasure
        cond[6] = FHE.asEbool(seat.secondMoves == 0); // quiet water
        cond[7] = ghostRow; // ghost run
        euint8 kind = _orderKind[s];
        ebool done = cond[7];
        for (uint8 k = 7; k > 0; k--) done = FHE.select(FHE.eq(kind, k - 1), cond[k - 1], done);
        return done;
    }

    /// @notice Open every secret of a finished table: placements, deals, final positions, heat, orders, finds,
    ///         coves and reefs. With `revealMoves` the audit can replay the whole table from chain data.
    function revealSecrets() external {
        if (phase != Phase.Finished) revert WrongPhase();
        uint256 n;
        for (uint8 s = 0; s < _settings.seats; s++) {
            for (uint8 b = 0; b < BOATS; b++) {
                n += _open(euint8.unwrap(_pos0[s][b]));
                n += _open(euint8.unwrap(_assign[s][b]));
                n += _open(euint8.unwrap(_pos[s][b]));
                n += _open(euint8.unwrap(_hull[s][b]));
                n += _open(euint8.unwrap(_state[s][b]));
            }
            n += _open(euint8.unwrap(_orderKind[s]));
            n += _open(euint8.unwrap(_orderN[s]));
            n += _open(euint8.unwrap(_finds[s]));
        }
        for (uint8 k = 0; k < _settings.coves; k++) n += _open(euint8.unwrap(_cove[k]));
        for (uint8 k = 0; k < _settings.reefs; k++) n += _open(euint8.unwrap(_reef[k]));
        emit Revealed(n);
    }

    /// @notice Open the move inputs `[from, from + count)` of the move log, after the table ends.
    function revealMoves(uint256 from, uint256 count) external {
        if (phase != Phase.Finished) revert WrongPhase();
        uint256 end = from + count;
        if (end > _moveLog.length) end = _moveLog.length;
        uint256 n;
        for (uint256 i = from; i < end; i++) n += _open(_moveLog[i]);
        emit Revealed(n);
    }

    function _open(bytes32 h) internal returns (uint256) {
        if (h == bytes32(0)) return 0;
        Impl.makePubliclyDecryptable(h);
        return 1;
    }

    // ---------------------------------------------------------------- views

    /// Encrypted handles of a seat, for its owner during play and for anyone after the reveal.
    function seatHandles(uint8 s)
        external
        view
        returns (bytes32 err, bytes32 finds, bytes32 orderKind, bytes32 orderN, bytes32 pingAnswer, bytes32 whisperLane, bytes32 side)
    {
        return (
            euint8.unwrap(_err[s]),
            euint8.unwrap(_finds[s]),
            euint8.unwrap(_orderKind[s]),
            euint8.unwrap(_orderN[s]),
            euint8.unwrap(_ping[s]),
            euint8.unwrap(_whisper[s]),
            euint8.unwrap(_side[s])
        );
    }

    function placementHandles(uint8 s, uint8 b) external view returns (bytes32 cell0, bytes32 assign) {
        return (euint8.unwrap(_pos0[s][b]), euint8.unwrap(_assign[s][b]));
    }

    function hazardHandles() external view returns (bytes32[3] memory coves, bytes32[3] memory reefs) {
        for (uint8 k = 0; k < MAX_HAZARDS; k++) {
            coves[k] = euint8.unwrap(_cove[k]);
            reefs[k] = euint8.unwrap(_reef[k]);
        }
    }

    function moveLog(uint256 from, uint256 count) external view returns (bytes32[] memory out) {
        uint256 end = from + count;
        if (end > _moveLog.length) end = _moveLog.length;
        out = new bytes32[](end > from ? end - from : 0);
        for (uint256 i = from; i < end; i++) out[i - from] = _moveLog[i];
    }

    function moveLogLength() external view returns (uint256) {
        return _moveLog.length;
    }
}
