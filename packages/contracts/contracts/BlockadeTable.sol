// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {TableStorage} from "./table/TableStorage.sol";
import {TableSetup} from "./table/TableSetup.sol";
import {TableMoves} from "./table/TableMoves.sol";
import {TableExtras} from "./table/TableExtras.sol";
import {TableSettle} from "./table/TableSettle.sol";

/// @title Cold Read: Blockade, one table
/// @notice Two to four smugglers hide four boats each on a 4x4 strait and bid on how many hulls sit in a lane.
///         A call makes the patrol count every hidden hull; only PASS or SEIZED is ever decrypted.
/// @dev The entry point of a table. Bidding, calling and settling a verdict live here; setup, pings and sides,
///      and the end of the table live in modules that run in this contract's context by delegatecall, routed by
///      selector in `fallback`. Built to be cloned: `initialize` replaces the constructor, and the module
///      addresses are immutables shared by every clone.
contract BlockadeTable is TableStorage {
    address public immutable SETUP;
    address public immutable MOVES;
    address public immutable EXTRAS;
    address public immutable SETTLE;

    constructor(address setup, address moves, address extras, address settle) {
        SETUP = setup;
        MOVES = moves;
        EXTRAS = extras;
        SETTLE = settle;
        initialized = true; // the implementation itself can never be set up; clones start with fresh storage
    }

    /// @notice Set up a fresh table. `creator_` (a lobby, the voyage, the Strait or a test) may preset its secrets.
    function initialize(Settings calldata s, Mods[4] calldata mods, address creator_) external {
        if (initialized) revert AlreadyInitialized();
        if (s.seats < 2 || s.seats > MAX_SEATS || s.strikes == 0 || s.openingMin == 0) revert BadSettings();
        if (s.crew && s.seats < 3) revert BadSettings();
        if (!s.seizeOnLoss && s.maxRounds == 0) revert BadSettings(); // nothing would ever end the table
        if (s.coves > MAX_HAZARDS || s.reefs > MAX_HAZARDS || s.heatLimit < 2 || s.heatLimit > 3) revert BadSettings();
        initialized = true;
        FHE.setCoprocessor(ZamaConfig.getEthereumCoprocessorConfig());
        creator = creator_;
        _settings = s;
        for (uint8 i = 0; i < MAX_SEATS; i++) _seats[i].mods = mods[i];
        phase = Phase.Open;
        winnerTeam = NONE; // state initialisers do not run in clones
    }

    // ---------------------------------------------------------------- play

    /// @notice Running hot: before a bid or call, make a first hidden move in its own transaction. The bid or
    ///         call that follows then carries the second move, which adds heat. Settles a boat owed first, as
    ///         the bid would. Not on the opening bid.
    function moveFirst(uint8 surrenderBoat, externalEuint8[3] calldata move, bytes calldata proof) external {
        uint8 s = _actor();
        if (!hasBid || !_settings.movement || firstMoveMade) revert WrongPhase();
        if (_seats[s].pendingSurrender) _surrender(s, surrenderBoat);
        _applyMove(s, false, move, proof);
        firstMoveMade = true;
    }

    /// @notice Bid `q` hulls in `lane`. After the opening bid it carries a hidden move: (index, d1, d2), where
    ///         index 4 means no move and d2 counts only for a Runner. After `moveFirst` it is the second move.
    /// @param surrenderBoat The boat to give up if one is owed from a lost sweep; 255 for the default.
    function bid(uint8 q, uint8 lane, uint8 surrenderBoat, externalEuint8[3] calldata move, bytes calldata proof)
        external
    {
        uint8 s = _actor();
        if (_seats[s].pendingSurrender) _surrender(s, surrenderBoat);
        if (_liveCount(s) == 0) {
            _eliminate(s, 1);
            _checkEnd();
            return;
        }
        if (lane > 7) revert NoSuchBid();
        if (q > _maxQuantity()) revert TooHigh();
        if (!_isHigher(q, lane)) revert NotHigher();
        if (hasBid && _settings.movement) _applyMove(s, firstMoveMade, move, proof);
        firstMoveMade = false;
        standing = Bid(q, lane, s);
        hasBid = true;
        emit BidMade(round, s, q, lane);
        _tick(s);
        toAct = _nextAlive(s);
    }

    /// @notice Call the standing bid, carrying a hidden move. Seats outside the call then seal a side while the
    ///         patrol counts the lane in the dark (`sweep`, a separate transaction to stay inside the gas cap).
    function challenge(uint8 surrenderBoat, externalEuint8[3] calldata move, bytes calldata proof) external {
        uint8 s = _actor();
        if (!hasBid) revert NothingToCall();
        if (!canCall(s)) revert PartnerCall();
        if (_seats[s].pendingSurrender) _surrender(s, surrenderBoat);
        if (_settings.movement) _applyMove(s, firstMoveMade, move, proof);
        firstMoveMade = false;
        _tick(s);
        caller = s;
        swept = false;
        emit Called(round, s, standing.q, standing.lane, standing.seat);

        bool anySides;
        for (uint8 t = 0; t < _settings.seats; t++) {
            bool inSides = _settings.sides && !_seats[t].out && t != s && t != standing.seat;
            _inSides[t] = inSides;
            _seats[t].sideSealed = false;
            anySides = anySides || inSides;
        }
        phase = Phase.Sides;
        sidesDeadline = uint64(block.timestamp) + (anySides ? _settings.sideWindow : 0);
        emit SidesOpen(round, _inSides, sidesDeadline);
    }

    /// @notice The patrol's sweep: count the lane under encryption and prepare spotted boats. Anyone may send it
    ///         once a call is made (the caller's client does). The verdict opens when the sides are sealed too.
    function sweep() external {
        if (phase != Phase.Sides || swept) revert WrongPhase();
        _delegate(MOVES, abi.encodeCall(TableMoves.countAndSpot, ()));
        _maybePublish(false);
    }

    /// @notice Anyone relays the KMS-signed cleartexts of the published handles (`publishedHandles()`, in
    ///         order: the verdict, each spotted-boat code, each side) and their proof. The contract checks the
    ///         signatures, publishes spotted boats and sides, and settles the round.
    function finalize(bytes calldata cleartexts, bytes calldata proof) external {
        if (phase != Phase.AwaitingVerdict) revert WrongPhase();
        uint256 n = _pubHandles.length;
        if (cleartexts.length != 32 * n) revert BadCleartexts();
        FHE.checkSignatures(_pubHandles, cleartexts, proof);

        bool pass = _word(cleartexts, 0) != 0;
        uint256 i = 1;
        for (uint256 k = 0; k < _pubSpotSeat.length; k++) {
            uint256 code = _word(cleartexts, i++);
            if (code != 0) emit Spotted(round, _pubSpotSeat[k], _pubSpotBoat[k], uint8((code - 1) >> 2) + 1, uint8((code - 1) & 3) + 1);
        }
        if (_pubSideSeat.length > 0) _paySides(cleartexts, i, pass);

        uint8 bidder = standing.seat;
        uint8 loser = pass ? caller : bidder;
        if (!pass) {
            _seats[bidder].cleanHands = false;
            _seats[caller].hunter = true;
        }
        emit Verdict(round, pass, caller, bidder, loser);
        phase = Phase.Bidding;
        Seat storage ls = _seats[loser];
        if (!ls.out && _settings.seizeOnLoss) {
            ls.strikes += 1;
            uint8 live = _liveCount(loser);
            if (ls.strikes >= _settings.strikes || live <= 1) {
                _eliminate(loser, live <= 1 && ls.strikes < _settings.strikes ? 1 : 0);
            } else {
                ls.pendingSurrender = true;
            }
        }
        if (_checkEnd()) return;
        _newRound(ls.out ? _nextAlive(loser) : loser);
    }

    /// @notice If a verdict never arrives, anyone may void the round after the timeout. Nobody loses a boat or
    ///         salvage; the round is replayed with the same opener. Moves already made stand.
    function voidRound() external {
        if (phase == Phase.AwaitingVerdict) {
            if (block.timestamp < verdictRequestedAt + _settings.verdictTimeout) revert TooEarly();
        } else if (phase == Phase.Sides) {
            if (block.timestamp < sidesDeadline + _settings.verdictTimeout) revert TooEarly();
        } else {
            revert WrongPhase();
        }
        emit RoundVoided(round);
        phase = Phase.Bidding;
        _newRound(opener);
    }

    // ---------------------------------------------------------------- views

    function settings() external view returns (Settings memory) {
        return _settings;
    }

    function maxQuantity() external view returns (uint8) {
        return _maxQuantity();
    }

    /// The opening minimum, lowered when so few hulls are left that it could never be met.
    function openingMin() public view returns (uint8) {
        uint8 m = _maxQuantity();
        uint8 o = _settings.openingMin < m ? _settings.openingMin : m;
        return o == 0 ? 1 : o;
    }

    function canCall(uint8 s) public view returns (bool) {
        if (!hasBid || phase != Phase.Bidding || toAct != s) return false;
        if (_settings.crew && _seats[standing.seat].team == _seats[s].team) {
            uint8 m = _maxQuantity();
            return !(standing.q < m || (standing.q == m && standing.lane < 7));
        }
        return true;
    }

    function seatOf(address player) external view returns (uint8) {
        for (uint8 s = 0; s < joined; s++) if (_seats[s].player == player) return s;
        return NONE;
    }

    function seatInfo(uint8 s) external view returns (Seat memory) {
        return _seats[s];
    }

    /// Encrypted handles of one boat: cell (row * 4 + column, from 0), state (flags | heat << 6) and hull.
    /// Only its owner (and a signalled partner, for the cell) may decrypt them during play.
    function boatHandles(uint8 s, uint8 b) external view returns (bytes32 cell, bytes32 state, bytes32 hull) {
        return (euint8.unwrap(_pos[s][b]), euint8.unwrap(_state[s][b]), euint8.unwrap(_hull[s][b]));
    }

    function errorCode(uint8 s) external view returns (bytes32) {
        return euint8.unwrap(_err[s]);
    }

    /// The handles opened at the last call, in the order `finalize` expects their cleartexts.
    function publishedHandles() external view returns (bytes32[] memory) {
        return _pubHandles;
    }

    function sidesOf() external view returns (bool[4] memory) {
        return _inSides;
    }

    // ---------------------------------------------------------------- internals

    function _actor() internal view returns (uint8 s) {
        if (phase != Phase.Bidding) revert WrongPhase();
        s = toAct;
        if (_seats[s].player != msg.sender) revert NotYourTurn();
    }

    function _isHigher(uint8 q, uint8 lane) internal view returns (bool) {
        if (!hasBid) return q >= openingMin();
        return q > standing.q || (q == standing.q && lane > standing.lane);
    }

    function _applyMove(uint8 s, bool second, externalEuint8[3] calldata move, bytes calldata proof) internal {
        bytes32[3] memory h;
        for (uint8 i = 0; i < 3; i++) h[i] = euint8.unwrap(FHE.fromExternal(move[i], proof));
        _delegate(MOVES, abi.encodeCall(TableMoves.applyMove, (s, second, h)));
    }

    function _paySides(bytes calldata cleartexts, uint256 i, bool pass) internal {
        uint8[4] memory sides;
        int8[4] memory pay;
        for (uint256 k = 0; k < _pubSideSeat.length; k++) {
            uint8 t = _pubSideSeat[k];
            uint8 v = uint8(_word(cleartexts, i++));
            sides[t] = v;
            if (v == 0) continue;
            bool right = (v == 1 && pass) || (v == 2 && !pass);
            pay[t] = right ? int8(1) : int8(-1);
            _seats[t].salvage += pay[t];
        }
        emit SidesRevealed(round, sides, pay);
    }

    function _word(bytes calldata data, uint256 i) internal pure returns (uint256 w) {
        assembly {
            w := calldataload(add(data.offset, mul(i, 32)))
        }
    }

    function _delegate(address module, bytes memory data) internal returns (bytes memory) {
        (bool ok, bytes memory ret) = module.delegatecall(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
        return ret;
    }

    /// Routes calls to the setup, extras and settle modules. The moves module is internal and never routed.
    fallback() external {
        bytes4 sig = msg.sig;
        address module;
        if (
            sig == TableSetup.join.selector || sig == TableSetup.start.selector
                || sig == TableSetup.presetSecrets.selector || sig == TableSetup.allowPlayers.selector
        ) {
            module = SETUP;
        } else if (
            sig == TableExtras.ping.selector || sig == TableExtras.signal.selector || sig == TableExtras.whisper.selector
                || sig == TableExtras.sealSide.selector || sig == TableExtras.closeSides.selector
                || sig == TableExtras.timeout.selector
        ) {
            module = EXTRAS;
        } else if (
            sig == TableSettle.settle.selector || sig == TableSettle.recordSettle.selector
                || sig == TableSettle.revealSecrets.selector || sig == TableSettle.revealMoves.selector
                || sig == TableSettle.seatHandles.selector || sig == TableSettle.placementHandles.selector
                || sig == TableSettle.hazardHandles.selector || sig == TableSettle.moveLog.selector
                || sig == TableSettle.moveLogLength.selector
        ) {
            module = SETTLE;
        } else {
            revert();
        }
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), module, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            switch ok
            case 0 { revert(0, returndatasize()) }
            default { return(0, returndatasize()) }
        }
    }
}
