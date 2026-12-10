// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// The voyage logbook. A finished voyage (the single-player campaign) is recorded with its full transcript in the
/// event log (so it can be read back even when sent through a smart account): every route choice and every
/// action at every table. The chain keeps the hash, the claimed score and
/// each player's best per day; the board replays transcripts with the published rules (the engine's
/// replayVoyage) and ranks only runs that replay to the score they claim.
contract VoyageBook {
    struct Entry {
        uint32 score;
        uint8 status; // 1 cleared, 2 lost
        uint32 seed;
        bytes32 transcript; // keccak256 of the transcript bytes
        uint64 at;
    }

    /// Best run per player per daily strait (by UTC day), and per player for free voyages (day 0).
    mapping(uint32 => mapping(address => Entry)) public bestOf;
    uint256 public runs;

    event Recorded(address indexed player, uint32 indexed day, uint32 seed, uint32 score, uint8 status, bytes32 transcript, bool best, bytes data);

    error NotToday();
    error BadStatus();
    error Empty();

    /// @param day the daily strait's UTC day, or 0 for a free voyage. A daily run is accepted on its day and the
    ///        day after, so a run that ends near midnight still counts.
    function record(uint32 day, uint32 seed, uint32 score, uint8 status, bytes calldata transcript) external {
        if (transcript.length == 0) revert Empty();
        if (status != 1 && status != 2) revert BadStatus();
        uint32 today = uint32(block.timestamp / 86400);
        if (day != 0 && day != today && day + 1 != today) revert NotToday();
        bytes32 h = keccak256(transcript);
        Entry storage b = bestOf[day][msg.sender];
        bool best = b.at == 0 || score > b.score;
        if (best) bestOf[day][msg.sender] = Entry(score, status, seed, h, uint64(block.timestamp));
        runs++;
        emit Recorded(msg.sender, day, seed, score, status, h, best, transcript);
    }
}
