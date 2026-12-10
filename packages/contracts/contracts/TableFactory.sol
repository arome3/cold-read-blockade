// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {TableStorage} from "./table/TableStorage.sol";

interface IBlockadeTable {
    function initialize(TableStorage.Settings calldata s, TableStorage.Mods[4] calldata mods, address creator) external;
}

/// @title Opens tables as cheap clones of one BlockadeTable
/// @notice Each table is an EIP-1167 minimal proxy of the implementation, with its own storage and ACL entries.
///         Whoever calls the factory becomes the table's creator; the Lobby, Voyage and Strait call it later.
contract TableFactory {
    address public immutable implementation;
    address[] public tables;
    mapping(address => bool) public isTable;

    event TableCreated(address indexed table, address indexed by, uint8 seats);

    constructor(address impl) {
        implementation = impl;
    }

    /// @notice Open a table with these settings and per-seat modifiers. The caller becomes its creator.
    function createTable(TableStorage.Settings calldata s, TableStorage.Mods[4] calldata mods) external returns (address t) {
        t = _clone(implementation);
        IBlockadeTable(t).initialize(s, mods, msg.sender);
        tables.push(t);
        isTable[t] = true;
        emit TableCreated(t, msg.sender, s.seats);
    }

    function tableCount() external view returns (uint256) {
        return tables.length;
    }

    /// The EIP-1167 minimal proxy.
    function _clone(address impl) internal returns (address instance) {
        assembly {
            mstore(0x00, or(shr(0xe8, shl(0x60, impl)), 0x3d602d80600a3d3981f3363d3d373d3d3d363d73000000))
            mstore(0x20, or(shl(0x78, impl), 0x5af43d82803e903d91602b57fd5bf3))
            instance := create(0, 0x09, 0x37)
        }
        require(instance != address(0), "clone failed");
    }
}
