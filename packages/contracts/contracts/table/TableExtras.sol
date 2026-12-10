// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {TableStorage} from "./TableStorage.sol";

/// @title Pings, crew signals and whispers, sealed sides and the clock
/// @dev Runs by delegatecall from `BlockadeTable`.
contract TableExtras is TableStorage {
    /// @notice On your own turn, ask how many boats `target` has in a lane you send encrypted (0..7).
    ///         Only you can read the answer; the table sees whom you asked about.
    function ping(uint8 target, externalEuint8 laneIn, bytes calldata proof) external {
        if (phase != Phase.Bidding) revert WrongPhase();
        uint8 s = toAct;
        Seat storage seat = _seats[s];
        if (seat.player != msg.sender) revert NotYourTurn();
        if (target >= _settings.seats || target == s || _seats[target].out) revert BadTarget();
        if (seat.mods.pingEveryRound && !seat.pingUsedThisRound) seat.pingUsedThisRound = true;
        else if (seat.pingsLeft > 0) seat.pingsLeft -= 1;
        else revert NoneLeft();

        euint8 lane = FHE.fromExternal(laneIn, proof);
        ebool isRow = FHE.lt(lane, 4);
        euint8 colWant = FHE.sub(lane, 4);
        euint8[] memory hits = new euint8[](BOATS);
        uint256 n;
        for (uint8 b = 0; b < BOATS; b++) {
            if (!_seats[target].alive[b]) continue;
            hits[n++] = FHE.asEuint8(_inLaneEnc(_pos[target][b], lane, isRow, colWant));
        }
        assembly {
            mstore(hits, n)
        }
        _ping[s] = _keep8(n == 0 ? FHE.asEuint8(0) : FHE.sum(hits), s);
        emit Pinged(round, s, target);
    }

    /// @notice Crew tables: show your partner where one boat stands now. Two per table.
    function signal(uint8 boat) external {
        (uint8 s, uint8 partner) = _crewPartner();
        Seat storage seat = _seats[s];
        if (seat.signalsLeft == 0) revert NoneLeft();
        if (boat >= BOATS || !seat.alive[boat]) revert BadTarget();
        seat.signalsLeft -= 1;
        FHE.allow(_pos[s][boat], _seats[partner].player);
        emit Signalled(s, partner, boat);
    }

    /// @notice Crew tables: send your partner one encrypted lane, a quiet "look here". Two per table.
    function whisper(externalEuint8 laneIn, bytes calldata proof) external {
        (uint8 s, uint8 partner) = _crewPartner();
        Seat storage seat = _seats[s];
        if (seat.whispersLeft == 0) revert NoneLeft();
        seat.whispersLeft -= 1;
        euint8 lane = _keep8(FHE.fromExternal(laneIn, proof), s);
        FHE.allow(lane, _seats[partner].player);
        _whisper[s] = lane;
        emit Whispered(s, partner);
    }

    /// @notice A seat outside the call seals a side: 0 stay out, 1 back the bid, 2 back the call.
    ///         Anything else counts as staying out.
    function sealSide(externalEuint8 sideIn, bytes calldata proof) external {
        if (phase != Phase.Sides) revert WrongPhase();
        uint8 s = _seatOf(msg.sender);
        if (s == NONE || !_inSides[s] || _seats[s].sideSealed) revert NotInSides();
        euint8 v = FHE.fromExternal(sideIn, proof);
        _side[s] = _keep8(FHE.select(FHE.gt(v, 2), FHE.asEuint8(0), v), s);
        _seats[s].sideSealed = true;
        emit SideSealed(round, s);
        _maybePublish(false);
    }

    /// @notice After the side window, anyone may open the verdict; unsealed sides count as staying out.
    function closeSides() external {
        if (phase != Phase.Sides) revert WrongPhase();
        if (block.timestamp < sidesDeadline) revert TooEarly();
        if (!swept) revert NotSwept();
        _maybePublish(true);
    }

    /// @notice When the player to act has run out of time, anyone may claim it. The seat is out.
    function timeout() external {
        if (phase != Phase.Bidding) revert WrongPhase();
        uint8 s = toAct;
        if (block.timestamp <= turnStartedAt + _seats[s].bank) revert TooEarly();
        emit TimedOut(s);
        _eliminate(s, 2);
        if (_checkEnd()) return;
        uint8 nxt = _nextAlive(s);
        uint8 live;
        for (uint8 t = 0; t < _settings.seats; t++) if (!_seats[t].out) live++;
        if (hasBid && standing.seat == nxt && live >= 2) {
            _newRound(nxt); // the bid came back to its owner: the round restarts with them opening
        } else {
            toAct = nxt;
            firstMoveMade = false;
            if (!hasBid) opener = nxt;
            turnStartedAt = uint64(block.timestamp);
        }
    }

    function _crewPartner() internal view returns (uint8 s, uint8 partner) {
        if (!_settings.crew || phase != Phase.Bidding) revert WrongPhase();
        s = _seatOf(msg.sender);
        if (s == NONE || _seats[s].out) revert NotYourTurn();
        for (uint8 t = 0; t < _settings.seats; t++) {
            if (t != s && !_seats[t].out && _seats[t].team == _seats[s].team) return (s, t);
        }
        revert NoPartner();
    }

    function _seatOf(address who) internal view returns (uint8) {
        for (uint8 s = 0; s < joined; s++) if (_seats[s].player == who) return s;
        return NONE;
    }
}
