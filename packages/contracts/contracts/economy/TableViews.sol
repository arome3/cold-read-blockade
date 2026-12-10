// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// @title Reading a table's public state from other contracts
library TableViews {
    struct ModsView {
        bool freeExtraMove;
        bool pingEveryRound;
        uint8 extraPings;
    }

    /// Mirrors TableStorage.Seat for decoding `seatInfo`.
    struct SeatView {
        address player;
        uint8 team;
        uint8 strikes;
        bool out;
        bool pendingSurrender;
        bool seizedOnOut;
        bool hotSinceCall;
        bool sideSealed;
        bool settled;
        bool orderDone;
        bool cleanHands;
        bool hunter;
        bool pingUsedThisRound;
        uint8 movesThisRound;
        uint8 secondMoves;
        uint8 pingsLeft;
        uint8 signalsLeft;
        uint8 whispersLeft;
        int16 salvage;
        uint32 bank;
        uint8[4] fleet;
        uint8[4] traits;
        bool[4] alive;
        bool[4] seized;
        ModsView mods;
    }

    function seat(address table, uint8 s) internal view returns (SeatView memory v) {
        (bool ok, bytes memory data) = table.staticcall(abi.encodeWithSignature("seatInfo(uint8)", s));
        require(ok, "seatInfo");
        v = abi.decode(data, (SeatView));
    }

    function u8(address table, string memory sig) internal view returns (uint8) {
        (bool ok, bytes memory data) = table.staticcall(abi.encodeWithSignature(sig));
        require(ok, sig);
        return abi.decode(data, (uint8));
    }

    function u64(address table, string memory sig) internal view returns (uint64) {
        (bool ok, bytes memory data) = table.staticcall(abi.encodeWithSignature(sig));
        require(ok, sig);
        return abi.decode(data, (uint64));
    }

    function seatOf(address table, address player) internal view returns (uint8) {
        (bool ok, bytes memory data) = table.staticcall(abi.encodeWithSignature("seatOf(address)", player));
        require(ok, "seatOf");
        return abi.decode(data, (uint8));
    }
}
