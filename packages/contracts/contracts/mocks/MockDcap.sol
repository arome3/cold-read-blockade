// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// Stands in for Automata's verifier in local tests: returns whatever output it was given for a quote's hash.
contract MockDcap {
    mapping(bytes32 => bytes) public outputs;
    mapping(bytes32 => bool) public known;

    function set(bytes calldata quote, bytes calldata output) external {
        outputs[keccak256(quote)] = output;
        known[keccak256(quote)] = true;
    }

    function verifyAndAttestOnChain(bytes calldata rawQuote) external payable returns (bool, bytes memory) {
        bytes32 k = keccak256(rawQuote);
        if (!known[k]) return (false, bytes("TCBR"));
        return (true, outputs[k]);
    }
}
