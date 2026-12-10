// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8} from "@fhevm/solidity/lib/FHE.sol";
import {TableStorage} from "./TableStorage.sol";

/// @title Hidden moves and the patrol's count
/// @dev Runs by delegatecall from `BlockadeTable` only; it is never routed to from outside.
///      Work that public facts make unnecessary is skipped: no Runner in the fleet, no second step; no reefs at
///      the table, no grounding; and so on. That keeps a two-move action inside the 16.7M gas cap.
contract TableMoves is TableStorage {
    struct Picked {
        ebool[4] me;
        ebool any;
        euint8 p; // cell
        euint8 st; // state
    }

    /// @notice Apply one move for seat `s`: (index, d1, d2) as input handles. A `second` move adds heat.
    ///         One move per transaction keeps every action well inside the gas cap.
    function applyMove(uint8 s, bool second, bytes32[3] calldata h) external {
        uint256 start = _moveLog.length;
        for (uint8 i = 0; i < 3; i++) {
            FHE.allowThis(euint8.wrap(h[i])); // kept for the reveal
            _moveLog.push(h[i]);
        }
        _one(s, euint8.wrap(h[0]), euint8.wrap(h[1]), euint8.wrap(h[2]), second, start);
    }

    function _one(uint8 s, euint8 idx, euint8 d1, euint8 d2, bool second, uint256 logIndex) internal {
        ebool bad = FHE.or(FHE.gt(idx, 4), FHE.or(FHE.gt(d1, 4), FHE.gt(d2, 4)));
        Picked memory p = _pick(s, idx, FHE.not(bad));
        bool reefs = _settings.reefs > 0;
        bool ghostable = _has(s, GHOST);

        // step once, twice for a Runner; a grounded boat does not move this time
        euint8 np = _step(p.p, d1);
        if (_has(s, RUNNER)) np = _step(np, FHE.select(_bit(p.st, F_RUNNER), d2, FHE.asEuint8(0)));
        ebool moved = p.any;
        euint8 st2 = p.st;
        if (reefs) {
            ebool grounded = _bit(p.st, F_GROUNDED);
            np = FHE.select(grounded, p.p, np);
            moved = FHE.and(p.any, FHE.not(grounded));
            st2 = FHE.and(st2, ~F_GROUNDED);
        }
        ebool searching = ghostable ? FHE.and(moved, FHE.not(_bit(p.st, F_GHOST))) : moved;
        _findCove(s, np, searching, p.st);
        if (reefs) {
            ebool onReef = FHE.eq(np, _reef[0]);
            for (uint8 k = 1; k < _settings.reefs; k++) onReef = FHE.or(onReef, FHE.eq(np, _reef[k]));
            st2 = FHE.or(st2, FHE.shl(FHE.asEuint8(FHE.and(searching, onReef)), 4)); // F_GROUNDED
        }
        if (second) st2 = _heat(s, p, st2, ghostable);

        for (uint8 b = 0; b < BOATS; b++) {
            if (!_seats[s].alive[b]) continue;
            _pos[s][b] = FHE.select(p.me[b], np, _pos[s][b]);
            _state[s][b] = FHE.select(p.me[b], st2, _state[s][b]);
            _grantBoat(s, b);
        }
        _setErr(s, FHE.asEuint8(bad));
        emit Moved(round, s, second, logIndex);
    }

    /// A second move adds one heat to its boat, unless it is the Fence's free move (public), the Ghost, or a
    /// quiet boat's first heat. At the heat limit the boat is spotted and its heat returns to zero.
    function _heat(uint8 s, Picked memory p, euint8 st2, bool ghostable) internal returns (euint8) {
        Seat storage seat = _seats[s];
        seat.secondMoves += 1;
        seat.hotSinceCall = true;
        if (seat.mods.freeExtraMove && seat.movesThisRound == 0) {
            seat.movesThisRound = 1;
            return st2;
        }
        ebool live = ghostable ? FHE.and(p.any, FHE.not(_bit(p.st, F_GHOST))) : p.any;
        ebool gain = live;
        if (_hasTrait(s, QUIET)) {
            ebool quiet = _bit(p.st, F_QUIET);
            st2 = FHE.select(FHE.and(live, quiet), FHE.and(st2, ~F_QUIET), st2);
            gain = FHE.and(live, FHE.not(quiet));
        }
        st2 = FHE.add(st2, FHE.shl(FHE.asEuint8(gain), 6)); // + one heat
        ebool hot = FHE.ge(st2, _settings.heatLimit * HEAT_UNIT);
        return FHE.select(hot, FHE.or(FHE.and(st2, HEAT_UNIT - 1), F_SPOTTED), st2);
    }

    /// Gather the chosen boat. A dead boat can never be chosen; index 4 chooses none.
    function _pick(uint8 s, euint8 idx, ebool good) internal returns (Picked memory p) {
        euint8 zero = FHE.asEuint8(0);
        euint8[] memory ps = new euint8[](BOATS);
        euint8[] memory sts = new euint8[](BOATS);
        uint256 n;
        bool first = true;
        for (uint8 b = 0; b < BOATS; b++) {
            if (!_seats[s].alive[b]) {
                p.me[b] = FHE.asEbool(false);
                continue;
            }
            p.me[b] = FHE.and(FHE.eq(idx, b), good);
            p.any = first ? p.me[b] : FHE.or(p.any, p.me[b]);
            first = false;
            ps[n] = FHE.select(p.me[b], _pos[s][b], zero);
            sts[n] = FHE.select(p.me[b], _state[s][b], zero);
            n++;
        }
        assembly {
            mstore(ps, n)
            mstore(sts, n)
        }
        p.p = FHE.sum(ps);
        p.st = FHE.sum(sts);
    }

    /// One step on a packed cell, stopping at the edge of the chart.
    function _step(euint8 cell, euint8 d) internal returns (euint8) {
        euint8 r = FHE.shr(cell, 2);
        euint8 c = FHE.and(cell, 3);
        euint8 up = FHE.asEuint8(FHE.and(FHE.eq(d, 1), FHE.ne(r, 0)));
        euint8 down = FHE.asEuint8(FHE.and(FHE.eq(d, 2), FHE.ne(r, 3)));
        euint8 left = FHE.asEuint8(FHE.and(FHE.eq(d, 3), FHE.ne(c, 0)));
        euint8 right = FHE.asEuint8(FHE.and(FHE.eq(d, 4), FHE.ne(c, 3)));
        return FHE.sub(FHE.add(cell, FHE.add(FHE.shl(down, 2), right)), FHE.add(FHE.shl(up, 2), left));
    }

    /// The first unclaimed cove on the boat's cell is found; a lucky boat's find counts twice.
    function _findCove(uint8 s, euint8 cell, ebool canFind, euint8 st) internal {
        if (_settings.coves == 0) return;
        ebool found;
        for (uint8 k = 0; k < _settings.coves; k++) {
            ebool here = FHE.and(FHE.eq(cell, _cove[k]), FHE.not(_coveClaimed[k]));
            ebool hit = k == 0 ? FHE.and(canFind, here) : FHE.and(FHE.and(canFind, FHE.not(found)), here);
            _coveClaimed[k] = FHE.or(_coveClaimed[k], hit);
            FHE.allowThis(_coveClaimed[k]);
            found = k == 0 ? hit : FHE.or(found, hit);
        }
        euint8 gain = FHE.asEuint8(found);
        if (_hasTrait(s, LUCKY)) gain = FHE.shl(gain, FHE.asEuint8(FHE.and(found, _bit(st, F_LUCKY))));
        _finds[s] = _keep8(FHE.add(_finds[s], gain), s);
    }

    /// @notice Count every live hull in the standing bid's lane, and prepare spotted boats for publication.
    ///         Only the PASS or SEIZED bit will ever be decrypted, never the count.
    function countAndSpot() external {
        euint8[] memory hits = new euint8[](uint256(_settings.seats) * BOATS);
        uint256 n;
        euint8 zero = FHE.asEuint8(0);
        uint8 lane = standing.lane;
        delete _pubHandles;
        delete _pubSpotSeat;
        delete _pubSpotBoat;
        delete _pubSideSeat;
        for (uint8 t = 0; t < _settings.seats; t++) {
            if (_seats[t].out) continue;
            for (uint8 b = 0; b < BOATS; b++) {
                if (!_seats[t].alive[b]) continue;
                hits[n++] = FHE.select(_inLane(_pos[t][b], lane), _hull[t][b], zero);
            }
        }
        assembly {
            mstore(hits, n)
        }
        verdict = FHE.ge(FHE.sum(hits), standing.q);
        FHE.allowThis(verdict);
        _pubHandles.push(ebool.unwrap(verdict));

        // A boat that ran hot is spotted: its cell + 1 is published with the verdict (0 = not spotted).
        for (uint8 t = 0; t < _settings.seats; t++) {
            if (!_seats[t].hotSinceCall) continue;
            _seats[t].hotSinceCall = false;
            if (_seats[t].out) continue;
            for (uint8 b = 0; b < BOATS; b++) {
                if (!_seats[t].alive[b]) continue;
                euint8 st = _state[t][b];
                euint8 code = FHE.select(_bit(st, F_SPOTTED), FHE.add(_pos[t][b], 1), zero);
                FHE.allowThis(code);
                _pubHandles.push(euint8.unwrap(code));
                _pubSpotSeat.push(t);
                _pubSpotBoat.push(b);
                _state[t][b] = FHE.and(st, ~F_SPOTTED);
                _grantBoat(t, b);
            }
        }
        swept = true;
        emit Swept(round);
    }
}
