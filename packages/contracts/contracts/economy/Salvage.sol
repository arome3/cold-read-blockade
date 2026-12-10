// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {TableViews} from "./TableViews.sol";

interface ITableFactory {
    function isTable(address t) external view returns (bool);
}

/// @title Salvage: the game's currency, an ERC-7984 confidential token
/// @notice Earned at tables (correct sides, done orders, cove finds) and in the Strait; spent at the Market.
///         Balances and transfers are encrypted; amounts minted for a table are public, like its results.
contract Salvage is ERC7984, ZamaEthereumConfig {
    address public owner;
    ITableFactory public immutable factory;
    mapping(address => bool) public minter;
    mapping(address => mapping(address => bool)) public claimed; // table => player => claimed

    event Claimed(address indexed table, address indexed player, uint64 amount);
    event MinterSet(address indexed who, bool on);

    error NotOwner();
    error NotMinter();
    error NotATable();
    error NotFinished();
    error AlreadyClaimed();
    error NotSettled();

    constructor(address factory_) ERC7984("Salvage", "SALV", "") {
        owner = msg.sender;
        factory = ITableFactory(factory_);
    }

    function setMinter(address who, bool on) external {
        if (msg.sender != owner) revert NotOwner();
        minter[who] = on;
        emit MinterSet(who, on);
    }

    /// @notice Minted by the Strait, the voyage and rewards contracts.
    function mint(address to, uint64 amount) external {
        if (!minter[msg.sender]) revert NotMinter();
        _mint(to, FHE.asEuint64(amount));
    }

    /// @notice Claim the salvage a seat earned at a finished, settled table. Negative totals pay nothing.
    function claimTable(address table) external returns (uint64 amount) {
        if (!factory.isTable(table)) revert NotATable();
        if (claimed[table][msg.sender]) revert AlreadyClaimed();
        (bool okPhase, bytes memory ph) = table.staticcall(abi.encodeWithSignature("phase()"));
        if (!okPhase || abi.decode(ph, (uint8)) != 5) revert NotFinished();
        (, bytes memory st) = table.staticcall(abi.encodeWithSignature("seatOf(address)", msg.sender));
        uint8 s = abi.decode(st, (uint8));
        (bool settled, int16 salvage) = _seat(table, s);
        if (!settled) revert NotSettled();
        claimed[table][msg.sender] = true;
        amount = salvage > 0 ? uint64(uint16(salvage)) : 0;
        if (amount > 0) _mint(msg.sender, FHE.asEuint64(amount));
        emit Claimed(table, msg.sender, amount);
    }

    function _seat(address table, uint8 s) internal view returns (bool settled, int16 salvage) {
        TableViews.SeatView memory v = TableViews.seat(table, s);
        return (v.settled, v.salvage);
    }
}
