// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {TableStorage} from "../table/TableStorage.sol";
import {TableViews} from "./TableViews.sol";

interface IFactory {
    function createTable(TableStorage.Settings calldata s, TableStorage.Mods[4] calldata mods) external returns (address);
}

interface IReservable {
    function allowPlayers(address[] calldata players) external;
}

/// @title The Lobby: invite tables, quick match and ante tables
/// @notice The Lobby opens every table it runs, so it can reserve seats. Invites name their players. Quick match
///         seats whoever is waiting when a table fills. Ante tables take a stake in a confidential token (test
///         cUSDT on Sepolia) before a seat is reserved, and pay the winners 95 blocks after the table ends, per
///         Zama's advice on reorgs.
contract Lobby is ZamaEthereumConfig {
    uint64 public constant REORG_WAIT = 95;
    /// A table that has not started this many blocks after it opened (about a day) can be called off and every
    /// stake returned.
    uint64 public constant START_WINDOW = 7200;

    struct Game {
        address table;
        address host;
        uint8 seats;
        uint64 ante; // in the stake token's smallest unit; 0 = free table
        bool paidOut;
        address[] staked;
        uint64 openedAt;
    }

    IFactory public immutable factory;
    IERC7984 public immutable stake;
    Game[] internal _games;
    mapping(uint256 => mapping(address => ebool)) internal _pendingAnte;
    mapping(uint256 => mapping(address => bool)) public anteConfirmed;
    mapping(uint8 => address[]) internal _queue; // by seat count
    TableStorage.Settings internal _quick;

    event GameOpened(uint256 indexed id, address indexed table, address indexed host, uint8 seats, uint64 ante);
    event Invited(uint256 indexed id, address[] players);
    event Queued(address indexed player, uint8 seats, uint256 waiting);
    event Matched(uint256 indexed id, address indexed table, address[] players);
    event AntePending(uint256 indexed id, address indexed player, bytes32 okHandle);
    event AnteConfirmed(uint256 indexed id, address indexed player, bool ok);
    event PaidOut(uint256 indexed id, address[] winners, uint64 each);
    event AnteRefunded(uint256 indexed id, address indexed player);
    event Cancelled(uint256 indexed id, uint256 refunds);

    error NoSuchGame();
    error FreeTable();
    error AlreadyStaked();
    error NothingPending();
    error NotFinished();
    error TooEarly();
    error AlreadyPaid();
    error BadSeats();
    error AlreadyQueued();
    error AlreadyStarted();

    constructor(address factory_, address stake_, TableStorage.Settings memory quick) {
        factory = IFactory(factory_);
        stake = IERC7984(stake_);
        _quick = quick;
    }

    function _open(TableStorage.Settings memory s, uint64 ante) internal returns (uint256 id, address table) {
        TableStorage.Mods[4] memory mods;
        table = factory.createTable(s, mods);
        id = _games.length;
        Game storage g = _games.push();
        g.table = table;
        g.host = msg.sender;
        g.seats = s.seats;
        g.ante = ante;
        g.openedAt = uint64(block.number);
        emit GameOpened(id, table, msg.sender, s.seats, ante);
    }

    /// @notice Open a table for named players (the host includes themselves). With an ante, each player must
    ///         also stake before their seat is reserved; `players` may then be empty (anyone who stakes may sit).
    function openInvite(TableStorage.Settings calldata s, address[] calldata players, uint64 ante) external returns (uint256 id) {
        address table;
        (id, table) = _open(s, ante);
        if (ante == 0) {
            IReservable(table).allowPlayers(players);
            emit Invited(id, players);
        } else {
            address[] memory none = new address[](0);
            IReservable(table).allowPlayers(none); // stakes reserve the seats
        }
    }

    /// @notice Wait for a free table of `seats` players with the standard settings. The last to arrive opens it.
    function queue(uint8 seats) external returns (uint256 id) {
        if (seats < 2 || seats > 4) revert BadSeats();
        address[] storage q = _queue[seats];
        for (uint256 i = 0; i < q.length; i++) if (q[i] == msg.sender) revert AlreadyQueued();
        q.push(msg.sender);
        emit Queued(msg.sender, seats, q.length);
        if (q.length < seats) return type(uint256).max;
        TableStorage.Settings memory s = _quick;
        s.seats = seats;
        address table;
        (id, table) = _open(s, 0);
        address[] memory players = q;
        IReservable(table).allowPlayers(players);
        delete _queue[seats];
        emit Matched(id, table, players);
    }

    function leaveQueue(uint8 seats) external {
        address[] storage q = _queue[seats];
        for (uint256 i = 0; i < q.length; i++) {
            if (q[i] == msg.sender) {
                q[i] = q[q.length - 1];
                q.pop();
                return;
            }
        }
    }

    /// @notice Stake the ante. The Lobby must be an operator of the player's stake token. The transfer moves
    ///         nothing if the balance is short, so whether it moved the full ante is opened before the seat is
    ///         reserved (`confirmAnte`).
    function payAnte(uint256 id) external {
        Game storage g = _game(id);
        if (g.ante == 0) revert FreeTable();
        if (anteConfirmed[id][msg.sender] || ebool.unwrap(_pendingAnte[id][msg.sender]) != bytes32(0)) revert AlreadyStaked();
        euint64 want = FHE.asEuint64(g.ante);
        FHE.allowTransient(want, address(stake));
        euint64 moved = stake.confidentialTransferFrom(msg.sender, address(this), want);
        ebool ok = FHE.eq(moved, g.ante);
        FHE.allowThis(ok);
        FHE.makePubliclyDecryptable(ok);
        _pendingAnte[id][msg.sender] = ok;
        emit AntePending(id, msg.sender, ebool.unwrap(ok));
    }

    /// @notice Anyone relays whether the ante moved: abi.encode(bool). If it did, the seat is reserved.
    function confirmAnte(uint256 id, address player, bytes calldata cleartexts, bytes calldata proof) external {
        Game storage g = _game(id);
        ebool ok = _pendingAnte[id][player];
        if (ebool.unwrap(ok) == bytes32(0) || anteConfirmed[id][player]) revert NothingPending();
        bytes32[] memory hs = new bytes32[](1);
        hs[0] = ebool.unwrap(ok);
        FHE.checkSignatures(hs, cleartexts, proof);
        bool moved = abi.decode(cleartexts, (bool));
        _pendingAnte[id][player] = ebool.wrap(bytes32(0));
        if (moved && g.staked.length >= g.seats) {
            // every seat is already paid for: a late stake goes straight back
            _send(player, g.ante);
            emit AnteRefunded(id, player);
            return;
        }
        if (moved) {
            anteConfirmed[id][player] = true;
            g.staked.push(player);
            address[] memory one = new address[](1);
            one[0] = player;
            IReservable(g.table).allowPlayers(one);
        }
        emit AnteConfirmed(id, player, moved);
    }

    /// @notice 95 blocks after the table ends, the pot goes to the winning side (split evenly in crew mode). If
    ///         nobody won (the rounds ran out), every stake is returned.
    function payOut(uint256 id) external {
        Game storage g = _game(id);
        if (g.paidOut) revert AlreadyPaid();
        if (TableViews.u8(g.table, "phase()") != 5) revert NotFinished();
        if (block.number < TableViews.u64(g.table, "endedAt()") + REORG_WAIT) revert TooEarly();
        g.paidOut = true;
        uint8 team = TableViews.u8(g.table, "winnerTeam()");
        address[] memory winners = new address[](g.staked.length);
        uint256 n;
        for (uint256 i = 0; i < g.staked.length; i++) {
            address p = g.staked[i];
            uint8 s = TableViews.seatOf(g.table, p);
            if (team == 255 || (s != 255 && TableViews.seat(g.table, s).team == team)) winners[n++] = p;
        }
        uint64 each = n == 0 ? 0 : uint64((uint256(g.ante) * g.staked.length) / n);
        if (team == 255) each = g.ante;
        for (uint256 i = 0; i < n; i++) _send(winners[i], each);
        assembly {
            mstore(winners, n)
        }
        emit PaidOut(id, winners, each);
    }

    /// @notice A table that never started is called off after START_WINDOW blocks: every stake goes back.
    function cancel(uint256 id) external {
        Game storage g = _game(id);
        if (g.paidOut) revert AlreadyPaid();
        if (TableViews.u8(g.table, "phase()") != 1) revert AlreadyStarted();
        if (block.number < g.openedAt + START_WINDOW) revert TooEarly();
        g.paidOut = true;
        for (uint256 i = 0; i < g.staked.length; i++) _send(g.staked[i], g.ante);
        emit Cancelled(id, g.staked.length);
    }

    function _send(address to, uint64 amount) internal {
        euint64 amt = FHE.asEuint64(amount);
        FHE.allowTransient(amt, address(stake));
        stake.confidentialTransfer(to, amt);
    }

    function gameCount() external view returns (uint256) {
        return _games.length;
    }

    function game(uint256 id) external view returns (address table, address host, uint8 seats, uint64 ante, bool paidOut, address[] memory staked) {
        Game storage g = _game(id);
        return (g.table, g.host, g.seats, g.ante, g.paidOut, g.staked);
    }

    function waiting(uint8 seats) external view returns (address[] memory) {
        return _queue[seats];
    }

    function _game(uint256 id) internal view returns (Game storage) {
        if (id >= _games.length) revert NoSuchGame();
        return _games[id];
    }
}
