// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint8} from "@fhevm/solidity/lib/FHE.sol";
import {Impl} from "@fhevm/solidity/lib/Impl.sol";

/// @title Shared storage and helpers for one Blockade table
/// @notice A table is one clone of `BlockadeTable`; its modules (`TableSetup`, `TableMoves`, `TableExtras`,
///         `TableSettle`) run in its context by delegatecall and share this exact layout. No module may declare
///         state of its own.
/// @dev Mirrors `packages/engine/src/rules.ts`. Each boat is two encrypted bytes: its cell (row * 4 + column,
///      both from 0) and its state (flags in bits 0..5, heat in bits 6..7). Lanes 0..3 are rows A..D and 4..7
///      are columns 1..4; directions are 0 stay, 1 up, 2 down, 3 left, 4 right. A boat index of 4 means
///      "no move"; anything above 4, or a direction above 4, is a stay with a private error code.
///      Every action must fit Ethereum's 16,777,216 gas cap per transaction (EIP-7825), which at about 55k gas
///      per encrypted operation is the binding limit, more than Zama's HCU limits.
abstract contract TableStorage {
    // ---------------------------------------------------------------- constants

    uint8 internal constant BOATS = 4;
    uint8 internal constant MAX_SEATS = 4;
    uint8 internal constant NONE = 255;
    uint8 internal constant MAX_HAZARDS = 3;

    /// Classes: Skiff, Freighter, Ghost, Runner. Hulls 1, 2, 0, 1; at most 4, 1, 1, 1 per fleet.
    uint8 internal constant SKIFF = 0;
    uint8 internal constant FREIGHTER = 1;
    uint8 internal constant GHOST = 2;
    uint8 internal constant RUNNER = 3;

    /// Traits, per fleet entry: none, quiet (first heat ignored), sharp-eyed (one more ping), lucky (a find pays two).
    uint8 internal constant QUIET = 1;
    uint8 internal constant SHARP = 2;
    uint8 internal constant LUCKY = 3;

    /// Bits of a boat's encrypted flags.
    uint8 internal constant F_RUNNER = 1;
    uint8 internal constant F_GHOST = 2;
    uint8 internal constant F_QUIET = 4; // quiet and not yet used
    uint8 internal constant F_LUCKY = 8;
    uint8 internal constant F_GROUNDED = 16;
    uint8 internal constant F_SPOTTED = 32;
    uint8 internal constant HEAT_UNIT = 64; // heat lives in bits 6..7

    // ---------------------------------------------------------------- types

    enum Phase {
        None,
        Open,
        Bidding,
        Sides,
        AwaitingVerdict,
        Finished
    }

    struct Settings {
        uint8 seats; // 2..4
        uint8 openingMin;
        uint8 strikes;
        uint8 maxRounds; // 0 = no limit
        uint8 heatLimit; // 2 or 3
        uint8 coves; // 0..3
        uint8 reefs; // 0..3
        uint8 pingsPerSeat;
        uint8 signalsPerSeat; // crew tables
        uint8 whispersPerSeat; // crew tables
        bool movement;
        bool crew; // team 0 (the crew) against team 1
        bool seizeOnLoss;
        bool sides;
        bool orders;
        uint32 verdictTimeout; // seconds before anyone may void a round whose verdict never came
        uint32 sideWindow; // seconds the seats outside a call have to seal a side
        uint32 timeBank; // each player's clock for the whole table
        uint32 timeIncrement; // added to a player's bank with every action
    }

    /// Boss and reward modifiers, set by the table's creator.
    struct Mods {
        bool freeExtraMove; // the Fence: one second move a round without heat
        bool pingEveryRound; // the Colonel and crew bosses
        uint8 extraPings;
    }

    struct Seat {
        address player;
        uint8 team;
        uint8 strikes;
        bool out;
        bool pendingSurrender;
        bool seizedOnOut; // the boat taken on a knockout is named at the reveal
        bool hotSinceCall; // made a second move since the last call: a boat may be spotted
        bool sideSealed;
        bool settled;
        bool orderDone;
        bool cleanHands; // none of this seat's bids was swept SEIZED
        bool hunter; // called a bid that was swept SEIZED
        bool pingUsedThisRound;
        uint8 movesThisRound; // the Fence's free move, public
        uint8 secondMoves; // the public heat gauge
        uint8 pingsLeft;
        uint8 signalsLeft;
        uint8 whispersLeft;
        int16 salvage;
        uint32 bank; // seconds left on this player's clock
        uint8[4] fleet; // public make-up, in the order the player listed it
        uint8[4] traits; // per fleet entry, public
        bool[4] alive;
        bool[4] seized;
        Mods mods;
    }

    struct Bid {
        uint8 q;
        uint8 lane;
        uint8 seat;
    }

    // ---------------------------------------------------------------- state

    bool public initialized;
    address public creator;
    bool public presetDone;
    Settings internal _settings;
    Phase public phase;
    uint8 public joined;
    uint16 public round;
    uint8 public opener;
    uint8 public toAct;
    bool public hasBid;
    Bid public standing;
    uint8 public winnerTeam;
    uint64 public turnStartedAt;
    bool public firstMoveMade; // the player to act has made a first move with `moveFirst`

    Seat[4] internal _seats;

    /// Encrypted per boat: cell 0..15, state (flags | heat << 6), hull 0..2.
    euint8[4][4] internal _pos;
    euint8[4][4] internal _state;
    euint8[4][4] internal _hull;
    /// As placed, for the audit.
    euint8[4][4] internal _pos0;
    euint8[4][4] internal _assign;

    /// Encrypted per seat.
    euint8[4] internal _err;
    euint8[4] internal _finds;
    ebool[4] internal _freighterLost;
    euint8[4] internal _orderKind;
    euint8[4] internal _orderN;
    euint8[4] internal _side;
    euint8[4] internal _ping;
    euint8[4] internal _whisper;
    ebool[4] internal _orderDoneEnc;

    /// Hidden coves and reefs, as cells 0..15 (row * 4 + column, both from 0).
    euint8[3] internal _cove;
    ebool[3] internal _coveClaimed;
    euint8[3] internal _reef;

    /// The call in progress.
    bool public swept; // the count for this call has been made
    ebool public verdict;
    uint8 public caller;
    uint64 public verdictRequestedAt;
    uint64 public sidesDeadline;
    bool[4] internal _inSides; // seats that seal a side on this call
    bytes32[] internal _pubHandles; // verdict, spotted boats, sides: in this order, checked at finalize
    uint8[] internal _pubSpotSeat;
    uint8[] internal _pubSpotBoat;
    uint8[] internal _pubSideSeat;

    /// Every move input, for the audit after the reveal: per action two moves of (index, d1, d2).
    bytes32[] internal _moveLog;

    /// Reserved seats: when set by the creator (an invite, a paid table), only these addresses may join.
    bool public restricted;
    mapping(address => bool) public allowedPlayer;
    /// The block the table ended at; stakes unlock 95 blocks later.
    uint64 public endedAt;

    // ---------------------------------------------------------------- events

    event Joined(uint8 indexed seat, address indexed player, uint8 team, uint8[4] fleet, uint8[4] traits);
    event Started(uint8 seats);
    event RoundStarted(uint16 round, uint8 opener);
    event BidMade(uint16 round, uint8 indexed seat, uint8 q, uint8 lane);
    event Moved(uint16 round, uint8 indexed seat, bool second, uint256 logIndex);
    event Surrendered(uint16 round, uint8 indexed seat, uint8 boat);
    event Called(uint16 round, uint8 indexed seat, uint8 q, uint8 lane, uint8 bidder);
    event SidesOpen(uint16 round, bool[4] seats, uint64 deadline);
    event SideSealed(uint16 round, uint8 indexed seat);
    event VerdictRequested(uint16 round, bytes32[] handles);
    event Verdict(uint16 round, bool pass, uint8 caller, uint8 bidder, uint8 loser);
    event Spotted(uint16 round, uint8 indexed seat, uint8 boat, uint8 row, uint8 col);
    event SidesRevealed(uint16 round, uint8[4] sides, int8[4] salvage);
    event RoundVoided(uint16 round);
    event Pinged(uint16 round, uint8 indexed seat, uint8 indexed target);
    event Signalled(uint8 indexed seat, uint8 indexed partner, uint8 boat);
    event Whispered(uint8 indexed seat, uint8 indexed partner);
    event TimedOut(uint8 indexed seat);
    event Out(uint8 indexed seat, uint8 reason); // 0 strikes, 1 no boats, 2 timeout
    event Ended(uint8 winnerTeam);
    event Swept(uint16 round);
    event SettleRequested(uint8 indexed seat, bytes32 doneHandle, bytes32 findsHandle);
    event Settled(uint8 indexed seat, bool orderDone, uint8 finds, int16 salvage);
    event Revealed(uint256 handles);

    // ---------------------------------------------------------------- errors

    error AlreadyInitialized();
    error BadSettings();
    error WrongPhase();
    error TableFull();
    error AlreadySeated();
    error BadFleet();
    error BadTeam();
    error NotYourTurn();
    error NoSuchBid();
    error TooHigh();
    error NotHigher();
    error NothingToCall();
    error PartnerCall();
    error TooEarly();
    error NotCreator();
    error NoPartner();
    error NoneLeft();
    error BadTarget();
    error NotInSides();
    error BadCleartexts();
    error NotSwept();
    error NotAllowed();

    // ---------------------------------------------------------------- shared helpers

    function _grantBoat(uint8 s, uint8 b) internal {
        address p = _seats[s].player;
        euint8 c = _pos[s][b];
        euint8 st = _state[s][b];
        FHE.allowThis(c);
        FHE.allowThis(st);
        FHE.allow(c, p);
        FHE.allow(st, p);
    }

    /// Whether a boat's cell lies in a lane known in the clear.
    function _inLane(euint8 cell, uint8 lane) internal returns (ebool) {
        return lane < 4 ? FHE.eq(FHE.shr(cell, 2), lane) : FHE.eq(FHE.and(cell, 3), lane - 4);
    }

    /// Whether a boat's cell lies in an encrypted lane (0..7).
    function _inLaneEnc(euint8 cell, euint8 lane, ebool isRow, euint8 colWant) internal returns (ebool) {
        return FHE.or(
            FHE.and(isRow, FHE.eq(FHE.shr(cell, 2), lane)), FHE.and(FHE.not(isRow), FHE.eq(FHE.and(cell, 3), colWant))
        );
    }

    function _has(uint8 s, uint8 cls) internal view returns (bool) {
        for (uint8 k = 0; k < BOATS; k++) if (_seats[s].fleet[k] == cls) return true;
        return false;
    }

    function _hasTrait(uint8 s, uint8 trait) internal view returns (bool) {
        for (uint8 k = 0; k < BOATS; k++) if (_seats[s].traits[k] == trait) return true;
        return false;
    }

    function _keep8(euint8 v, uint8 s) internal returns (euint8) {
        FHE.allowThis(v);
        FHE.allow(v, _seats[s].player);
        return v;
    }

    function _setErr(uint8 s, euint8 code) internal {
        _err[s] = _keep8(code, s);
    }

    function _bit(euint8 flags, uint8 bit) internal returns (ebool) {
        return FHE.ne(FHE.and(flags, bit), 0);
    }

    function _liveCount(uint8 s) internal view returns (uint8 n) {
        for (uint8 b = 0; b < BOATS; b++) if (_seats[s].alive[b]) n++;
    }

    function _nextAlive(uint8 from) internal view returns (uint8) {
        uint8 n = _settings.seats;
        for (uint8 k = 1; k <= n; k++) {
            uint8 s = (from + k) % n;
            if (!_seats[s].out) return s;
        }
        return from;
    }

    function _maxQuantity() internal view returns (uint8 total) {
        for (uint8 s = 0; s < _settings.seats; s++) {
            if (_seats[s].out) continue;
            uint8 live = _liveCount(s);
            uint8 twos;
            uint8 ones;
            for (uint8 k = 0; k < BOATS; k++) {
                uint8 c = _seats[s].fleet[k];
                if (c == FREIGHTER) twos++;
                else if (c != GHOST) ones++;
            }
            uint8 take2 = twos < live ? twos : live;
            uint8 rest = live - take2;
            total += 2 * take2 + (ones < rest ? ones : rest);
        }
    }

    function _surrender(uint8 s, uint8 boat) internal {
        Seat storage seat = _seats[s];
        if (boat >= BOATS || !seat.alive[boat]) {
            boat = NONE;
            for (uint8 b = BOATS; b > 0; b--) {
                if (seat.alive[b - 1]) {
                    boat = b - 1;
                    break;
                }
            }
        }
        seat.alive[boat] = false;
        seat.seized[boat] = true;
        seat.pendingSurrender = false;
        _freighterLost[s] = FHE.or(_freighterLost[s], FHE.eq(_hull[s][boat], 2));
        FHE.allowThis(_freighterLost[s]);
        emit Surrendered(round, s, boat);
    }

    /// A knockout takes the cheapest boat (Skiff, Ghost, Runner, Freighter): the Freighter only if it is the last.
    function _eliminate(uint8 s, uint8 reason) internal {
        Seat storage seat = _seats[s];
        uint8 live = _liveCount(s);
        seat.out = true;
        if (live > 0) seat.seizedOnOut = true;
        if (live == 1) {
            for (uint8 b = 0; b < BOATS; b++) {
                if (seat.alive[b]) {
                    _freighterLost[s] = FHE.or(_freighterLost[s], FHE.eq(_hull[s][b], 2));
                    FHE.allowThis(_freighterLost[s]);
                }
            }
        }
        for (uint8 b = 0; b < BOATS; b++) seat.alive[b] = false;
        seat.pendingSurrender = false;
        emit Out(s, reason);
    }

    function _checkEnd() internal returns (bool) {
        if (_settings.crew) {
            bool bossLeft;
            for (uint8 s = 0; s < _settings.seats; s++) {
                if (_seats[s].team == 0 && _seats[s].out) return _end(1);
                if (_seats[s].team == 1 && !_seats[s].out) bossLeft = true;
            }
            if (!bossLeft) return _end(0);
            return false;
        }
        uint8 teams;
        uint8 last = NONE;
        for (uint8 s = 0; s < _settings.seats; s++) {
            if (_seats[s].out) continue;
            if (_seats[s].team != last) {
                teams++;
                last = _seats[s].team;
            }
        }
        if (teams <= 1) return _end(last);
        return false;
    }

    function _end(uint8 team) internal returns (bool) {
        phase = Phase.Finished;
        endedAt = uint64(block.number);
        winnerTeam = team;
        emit Ended(team);
        return true;
    }

    function _newRound(uint8 newOpener) internal {
        round += 1;
        hasBid = false;
        delete standing;
        opener = newOpener;
        toAct = newOpener;
        firstMoveMade = false;
        turnStartedAt = uint64(block.timestamp);
        for (uint8 s = 0; s < _settings.seats; s++) {
            _seats[s].movesThisRound = 0;
            _seats[s].pingUsedThisRound = false;
        }
        if (_settings.maxRounds != 0 && round > _settings.maxRounds) {
            _end(NONE);
            return;
        }
        emit RoundStarted(round, newOpener);
    }

    /// Open the call once the count is made and every side is sealed (or the window has closed).
    function _maybePublish(bool windowClosed) internal {
        if (!swept) return;
        if (!windowClosed) {
            for (uint8 t = 0; t < _settings.seats; t++) if (_inSides[t] && !_seats[t].sideSealed) return;
        }
        _publish();
    }

    /// Make the verdict, spotted boats and sealed sides publicly decryptable together. Sides are opened only now,
    /// after every side is sealed, so nobody can read the verdict before choosing a side.
    function _publish() internal {
        for (uint8 s = 0; s < _settings.seats; s++) {
            if (!_inSides[s]) continue;
            if (!_seats[s].sideSealed) _side[s] = _keep8(FHE.asEuint8(0), s);
            _pubHandles.push(euint8.unwrap(_side[s]));
            _pubSideSeat.push(s);
        }
        for (uint256 i = 0; i < _pubHandles.length; i++) Impl.makePubliclyDecryptable(_pubHandles[i]); // mixed types
        phase = Phase.AwaitingVerdict;
        verdictRequestedAt = uint64(block.timestamp);
        emit VerdictRequested(round, _pubHandles);
    }

    /// Charge the acting player's clock and top it up.
    function _tick(uint8 s) internal {
        uint256 used = block.timestamp - turnStartedAt;
        uint256 bank = _seats[s].bank;
        bank = used >= bank ? 0 : bank - used;
        bank += _settings.timeIncrement;
        _seats[s].bank = uint32(bank > type(uint32).max ? type(uint32).max : bank);
        turnStartedAt = uint64(block.timestamp);
    }
}
