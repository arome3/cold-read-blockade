// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {TableStorage} from "./TableStorage.sol";

/// @title Table setup: seats, secret placement, hidden coves, reefs and orders
/// @dev Runs by delegatecall from `BlockadeTable`.
contract TableSetup is TableStorage {
    /// @notice The creator (the Strait, a test, a checkpoint) may hand over the table's secrets instead of
    ///         having them drawn at random: three cove cells, three reef cells (0..15), four order kinds (0..7)
    ///         and four order parameters (0..7), as fourteen encrypted values with one proof.
    function presetSecrets(externalEuint8[14] calldata enc, bytes calldata proof) external {
        if (msg.sender != creator) revert NotCreator();
        if (phase != Phase.Open || presetDone) revert WrongPhase();
        for (uint8 k = 0; k < MAX_HAZARDS; k++) {
            _cove[k] = _keepThis(FHE.and(FHE.fromExternal(enc[k], proof), 15));
            _reef[k] = _keepThis(FHE.and(FHE.fromExternal(enc[3 + k], proof), 15));
        }
        for (uint8 s = 0; s < MAX_SEATS; s++) {
            _orderKind[s] = _keepThis(FHE.and(FHE.fromExternal(enc[6 + s], proof), 7));
            _orderN[s] = _keepThis(FHE.and(FHE.fromExternal(enc[10 + s], proof), 7));
        }
        presetDone = true;
    }

    /// @notice The creator reserves the table for these players (an invite or a paid table). May be called again
    ///         to add players while seats are open.
    function allowPlayers(address[] calldata players) external {
        if (msg.sender != creator) revert NotCreator();
        if (phase != Phase.Open) revert WrongPhase();
        restricted = true;
        for (uint256 i = 0; i < players.length; i++) allowedPlayer[players[i]] = true;
    }

    /// @notice Take the next seat with four boats placed in secret.
    /// @param team Crew tables only: 0 for the crew, 1 for the boss side. Ignored elsewhere.
    /// @param fleet The public make-up, e.g. [Skiff, Skiff, Freighter, Runner].
    /// @param traits Per fleet entry: 0 none, 1 quiet, 2 sharp-eyed, 3 lucky. Public, like the fleet.
    /// @param enc Eight encrypted values sharing one proof: each boat's cell 0..3 (row * 4 + column, from 0;
    ///        only the low four bits count) and the assignment 4..7, where boat i is `fleet[assignment[i]]`. An
    ///        assignment that is not a permutation falls back to boat i = fleet[i] and sets the error code.
    function join(
        uint8 team,
        uint8[4] calldata fleet,
        uint8[4] calldata traits,
        externalEuint8[8] calldata enc,
        bytes calldata proof
    ) external {
        if (phase != Phase.Open) revert WrongPhase();
        if (joined >= _settings.seats) revert TableFull();
        for (uint8 k = 0; k < joined; k++) if (_seats[k].player == msg.sender) revert AlreadySeated();
        if (restricted && !allowedPlayer[msg.sender]) revert NotAllowed();
        _checkFleet(fleet, traits);
        uint8 s = joined;
        _seatUp(s, team, fleet, traits);
        (euint8[4] memory a, ebool ok) = _place(s, enc, proof);
        _deal(s, a, ok, fleet, traits);
        euint8 zero = FHE.asEuint8(0);
        _setErr(s, FHE.select(ok, zero, FHE.asEuint8(1)));
        _finds[s] = _keep8(zero, s);
        _freighterLost[s] = FHE.asEbool(false);
        FHE.allowThis(_freighterLost[s]);
        joined = s + 1;
        emit Joined(s, msg.sender, _seats[s].team, fleet, traits);
    }

    function _seatUp(uint8 s, uint8 team, uint8[4] calldata fleet, uint8[4] calldata traits) internal {
        if (_settings.crew) {
            if (team > 1) revert BadTeam();
        } else {
            team = 100 + s;
        }
        Seat storage seat = _seats[s];
        seat.player = msg.sender;
        seat.team = team;
        seat.fleet = fleet;
        seat.traits = traits;
        seat.cleanHands = true;
        uint8 sharp;
        for (uint8 k = 0; k < BOATS; k++) {
            seat.alive[k] = true;
            if (traits[k] == SHARP) sharp++;
        }
        seat.pingsLeft = _settings.pingsPerSeat + seat.mods.extraPings + sharp;
        seat.signalsLeft = _settings.crew ? _settings.signalsPerSeat : 0;
        seat.whispersLeft = _settings.crew ? _settings.whispersPerSeat : 0;
    }

    /// Cells, and a check that the assignment uses each fleet entry exactly once.
    function _place(uint8 s, externalEuint8[8] calldata enc, bytes calldata proof)
        internal
        returns (euint8[4] memory a, ebool ok)
    {
        for (uint8 b = 0; b < BOATS; b++) {
            _pos[s][b] = FHE.and(FHE.fromExternal(enc[b], proof), 15);
            a[b] = FHE.fromExternal(enc[4 + b], proof);
        }
        ok = FHE.lt(a[0], 4);
        for (uint8 i = 1; i < BOATS; i++) {
            ok = FHE.and(ok, FHE.lt(a[i], 4));
            for (uint8 j = 0; j < i; j++) ok = FHE.and(ok, FHE.ne(a[i], a[j]));
        }
    }

    /// Hull and flags of each boat from the hidden assignment: boat b is fleet entry k.
    function _deal(uint8 s, euint8[4] memory a, ebool ok, uint8[4] calldata fleet, uint8[4] calldata traits) internal {
        euint8 zero = FHE.asEuint8(0);
        euint8[4] memory hullOf;
        euint8[4] memory flagsOf;
        for (uint8 k = 0; k < BOATS; k++) {
            uint8 c = fleet[k];
            hullOf[k] = FHE.asEuint8(c == FREIGHTER ? 2 : c == GHOST ? 0 : 1);
            uint8 f = (c == RUNNER ? F_RUNNER : 0) | (c == GHOST ? F_GHOST : 0) | (traits[k] == QUIET ? F_QUIET : 0)
                | (traits[k] == LUCKY ? F_LUCKY : 0);
            flagsOf[k] = FHE.asEuint8(f);
        }
        for (uint8 b = 0; b < BOATS; b++) {
            euint8 k = FHE.select(ok, a[b], FHE.asEuint8(b));
            euint8[] memory hs = new euint8[](BOATS);
            euint8[] memory fs = new euint8[](BOATS);
            for (uint8 j = 0; j < BOATS; j++) {
                ebool e = FHE.eq(k, j);
                hs[j] = FHE.select(e, hullOf[j], zero);
                fs[j] = FHE.select(e, flagsOf[j], zero);
            }
            _hull[s][b] = _keep8(FHE.sum(hs), s);
            _state[s][b] = FHE.sum(fs);
            _assign[s][b] = _keep8(k, s);
            _pos0[s][b] = _keep8(_pos[s][b], s);
            _grantBoat(s, b);
        }
    }

    /// @notice Begin play once every seat is taken. Anyone may call it. Coves, reefs and orders are drawn here
    ///         by encrypted randomness, unless the creator preset them.
    function start() external {
        if (phase != Phase.Open || joined < _settings.seats) revert WrongPhase();
        if (_settings.crew) {
            bool crewSeen;
            bool bossSeen;
            for (uint8 s = 0; s < _settings.seats; s++) {
                if (_seats[s].team == 0) crewSeen = true;
                else bossSeen = true;
            }
            if (!crewSeen || !bossSeen) revert BadTeam();
        }
        if (!presetDone) {
            for (uint8 k = 0; k < _settings.coves; k++) _cove[k] = _keepThis(FHE.randEuint8(16));
            for (uint8 k = 0; k < _settings.reefs; k++) _reef[k] = _keepThis(FHE.randEuint8(16));
        }
        for (uint8 k = 0; k < _settings.coves; k++) {
            _coveClaimed[k] = FHE.asEbool(false);
            FHE.allowThis(_coveClaimed[k]);
        }
        for (uint8 s = 0; s < _settings.seats; s++) {
            _seats[s].bank = _settings.timeBank;
            if (!_settings.orders) continue;
            euint8 kind = presetDone ? _orderKind[s] : FHE.randEuint8(8);
            euint8 n = presetDone ? _orderN[s] : FHE.randEuint8(8);
            // an order the fleet cannot complete is replaced by the next one
            if (!_has(s, FREIGHTER)) kind = FHE.select(FHE.eq(kind, 2), FHE.asEuint8(3), kind);
            if (!_has(s, GHOST)) kind = FHE.select(FHE.eq(kind, 7), FHE.asEuint8(0), kind);
            _orderKind[s] = _keep8(kind, s);
            _orderN[s] = _keep8(n, s);
        }
        phase = Phase.Bidding;
        round = 1;
        opener = 0;
        toAct = 0;
        turnStartedAt = uint64(block.timestamp);
        emit Started(_settings.seats);
        emit RoundStarted(1, 0);
    }

    function _checkFleet(uint8[4] calldata fleet, uint8[4] calldata traits) internal pure {
        uint8[4] memory count;
        for (uint8 k = 0; k < BOATS; k++) {
            if (fleet[k] > RUNNER || traits[k] > LUCKY) revert BadFleet();
            count[fleet[k]]++;
        }
        if (count[FREIGHTER] > 1 || count[GHOST] > 1 || count[RUNNER] > 1) revert BadFleet();
    }

    function _keepThis(euint8 v) internal returns (euint8) {
        FHE.allowThis(v);
        return v;
    }
}
