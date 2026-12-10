// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {TableStorage} from "../table/TableStorage.sol";

interface ILadderFactory {
    function createTable(TableStorage.Settings calldata s, TableStorage.Mods[4] calldata mods) external returns (address);
}

/// Ranked play. Ranked tables are opened here, all with one standard rule set, so a rating means the same thing
/// everywhere. Once a day a rater publishes the whole ladder: the ratings file itself travels in the calldata and
/// its hash is stored, so anyone can fetch it from the transaction, recompute it from the chain with the published
/// rules (apps/prototype/src/chain/ladder.ts), and compare.
contract Ladder {
    struct Day {
        bytes32 root; // keccak256 of the ratings file
        uint64 cutoffBlock; // tables that ended at or before this block are counted
        uint64 at;
        address rater;
    }

    ILadderFactory public immutable factory;
    address public owner;
    mapping(address => bool) public raters;
    mapping(address => bool) public ranked;
    address[] public rankedTables;
    mapping(uint32 => Day) public dayOf; // by UTC day number (unix time / 86400)
    uint32 public latestDay;

    event RankedOpened(address indexed table, address indexed host, uint8 seats);
    event RatingsPublished(uint32 indexed day, bytes32 root, uint64 cutoffBlock, address rater);
    event RaterSet(address indexed rater, bool allowed);

    error NotOwner();
    error NotRater();
    error BadSeats();
    error OldDay();
    error FutureCutoff();

    constructor(ILadderFactory factory_) {
        factory = factory_;
        owner = msg.sender;
        raters[msg.sender] = true;
        emit RaterSet(msg.sender, true);
    }

    /// The ranked rule set: one seat per player, coves, a reef, pings, sides and orders, a 30-minute clock.
    function standardSettings(uint8 seats) public pure returns (TableStorage.Settings memory s) {
        s.seats = seats;
        s.openingMin = 2;
        s.strikes = 2;
        s.maxRounds = 0;
        s.heatLimit = 3;
        s.coves = 2;
        s.reefs = 1;
        s.pingsPerSeat = 1;
        s.movement = true;
        s.seizeOnLoss = true;
        s.sides = true;
        s.orders = true;
        s.verdictTimeout = 1800;
        s.sideWindow = 90;
        s.timeBank = 1800;
        s.timeIncrement = 30;
    }

    function openRanked(uint8 seats) external returns (address table) {
        if (seats < 2 || seats > 4) revert BadSeats();
        TableStorage.Mods[4] memory none;
        table = factory.createTable(standardSettings(seats), none);
        ranked[table] = true;
        rankedTables.push(table);
        emit RankedOpened(table, msg.sender, seats);
    }

    function publish(uint32 day, uint64 cutoffBlock, bytes calldata ratings) external {
        if (!raters[msg.sender]) revert NotRater();
        if (day <= latestDay) revert OldDay();
        if (cutoffBlock >= block.number) revert FutureCutoff();
        bytes32 root = keccak256(ratings);
        dayOf[day] = Day(root, cutoffBlock, uint64(block.timestamp), msg.sender);
        latestDay = day;
        emit RatingsPublished(day, root, cutoffBlock, msg.sender);
    }

    function setRater(address r, bool allowed) external {
        if (msg.sender != owner) revert NotOwner();
        raters[r] = allowed;
        emit RaterSet(r, allowed);
    }

    function rankedCount() external view returns (uint256) {
        return rankedTables.length;
    }
}
