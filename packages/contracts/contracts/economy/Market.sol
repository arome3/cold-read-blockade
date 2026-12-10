// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";

/// @title The Market: sealed-bid auctions paid in salvage
/// @notice Refits and impounded boats are sold by sealed bid. Each bid is an encrypted amount of salvage moved
///         into escrow; the contract keeps the highest bid and its bidder encrypted. When the auction closes only
///         the winner and the winning price are opened. Losing bids are refunded without ever being revealed.
/// @dev Bidders first make the Market an operator of their salvage (`setOperator`). A bid larger than a
///      bidder's balance moves nothing and so can never win.
contract Market is ZamaEthereumConfig {
    struct Lot {
        string item; // e.g. "refit", "impound:<table>:<seat>:<boat>"
        uint64 reserve;
        uint64 closesAt;
        address seller; // receives the price; address(0) burns it to the Market
        bool closed;
        bool settled;
        address winner;
        uint64 price;
        euint64 best;
        euint64 bestIndex;
        address[] bidders;
    }

    IERC7984 public immutable salvage;
    address public owner;
    mapping(address => bool) public lister;
    Lot[] internal _lots;
    mapping(uint256 => mapping(address => euint64)) internal _escrow;
    mapping(uint256 => mapping(address => bool)) public refunded;

    event Listed(uint256 indexed id, string item, uint64 reserve, uint64 closesAt);
    event BidPlaced(uint256 indexed id, address indexed bidder);
    event Closing(uint256 indexed id, bytes32 bestHandle, bytes32 indexHandle);
    event Sold(uint256 indexed id, address indexed winner, uint64 price);
    event Unsold(uint256 indexed id);

    error NotOwner();
    error NotLister();
    error Closed();
    error StillOpen();
    error AlreadyBid();
    error NoSuchLot();
    error BadCleartexts();
    error NotRefundable();

    constructor(address salvage_) {
        salvage = IERC7984(salvage_);
        owner = msg.sender;
        lister[msg.sender] = true;
    }

    function setLister(address who, bool on) external {
        if (msg.sender != owner) revert NotOwner();
        lister[who] = on;
    }

    function list(string calldata item, uint64 reserve, uint64 duration, address seller) external returns (uint256 id) {
        if (!lister[msg.sender]) revert NotLister();
        id = _lots.length;
        Lot storage l = _lots.push();
        l.item = item;
        l.reserve = reserve;
        l.closesAt = uint64(block.timestamp) + duration;
        l.seller = seller;
        l.best = FHE.asEuint64(0);
        l.bestIndex = FHE.asEuint64(0);
        FHE.allowThis(l.best);
        FHE.allowThis(l.bestIndex);
        emit Listed(id, item, reserve, l.closesAt);
    }

    /// @notice A sealed bid: an encrypted amount of salvage, moved into escrow. One bid per bidder per lot.
    function bid(uint256 id, externalEuint64 amountIn, bytes calldata proof) external {
        Lot storage l = _lot(id);
        if (block.timestamp >= l.closesAt || l.closed) revert Closed();
        if (euint64.unwrap(_escrow[id][msg.sender]) != bytes32(0)) revert AlreadyBid();
        euint64 amount = FHE.fromExternal(amountIn, proof);
        FHE.allowTransient(amount, address(salvage));
        euint64 moved = salvage.confidentialTransferFrom(msg.sender, address(this), amount);
        FHE.allowThis(moved);
        FHE.allow(moved, msg.sender);
        _escrow[id][msg.sender] = moved;
        uint64 index = uint64(l.bidders.length) + 1; // 0 means no winner
        l.bidders.push(msg.sender);
        ebool higher = FHE.and(FHE.gt(moved, l.best), FHE.ge(moved, l.reserve));
        l.best = FHE.select(higher, moved, l.best);
        l.bestIndex = FHE.select(higher, FHE.asEuint64(index), l.bestIndex);
        FHE.allowThis(l.best);
        FHE.allowThis(l.bestIndex);
        emit BidPlaced(id, msg.sender);
    }

    /// @notice After the closing time, anyone opens the winner and the price (and nothing else).
    function close(uint256 id) external {
        Lot storage l = _lot(id);
        if (block.timestamp < l.closesAt) revert StillOpen();
        if (l.closed) revert Closed();
        l.closed = true;
        FHE.makePubliclyDecryptable(l.best);
        FHE.makePubliclyDecryptable(l.bestIndex);
        emit Closing(id, euint64.unwrap(l.best), euint64.unwrap(l.bestIndex));
    }

    /// @notice Anyone relays the KMS-signed winner and price: abi.encode(uint64 price, uint64 index).
    function settle(uint256 id, bytes calldata cleartexts, bytes calldata proof) external {
        Lot storage l = _lot(id);
        if (!l.closed || l.settled) revert Closed();
        bytes32[] memory hs = new bytes32[](2);
        hs[0] = euint64.unwrap(l.best);
        hs[1] = euint64.unwrap(l.bestIndex);
        FHE.checkSignatures(hs, cleartexts, proof);
        if (cleartexts.length != 64) revert BadCleartexts();
        (uint64 price, uint64 index) = abi.decode(cleartexts, (uint64, uint64));
        l.settled = true;
        if (index == 0) {
            emit Unsold(id);
            return;
        }
        address w = l.bidders[index - 1];
        l.winner = w;
        l.price = price;
        refunded[id][w] = true; // the winner's escrow is the price
        if (l.seller != address(0)) {
            euint64 pay = _escrow[id][w];
            FHE.allowTransient(pay, address(salvage));
            salvage.confidentialTransfer(l.seller, pay);
        }
        emit Sold(id, w, price);
    }

    /// @notice A losing bidder takes their escrow back, still encrypted.
    function refund(uint256 id) external {
        Lot storage l = _lot(id);
        if (!l.settled || refunded[id][msg.sender]) revert NotRefundable();
        euint64 amount = _escrow[id][msg.sender];
        if (euint64.unwrap(amount) == bytes32(0)) revert NotRefundable();
        refunded[id][msg.sender] = true;
        FHE.allowTransient(amount, address(salvage));
        salvage.confidentialTransfer(msg.sender, amount);
    }

    function lotCount() external view returns (uint256) {
        return _lots.length;
    }

    function lot(uint256 id)
        external
        view
        returns (string memory item, uint64 reserve, uint64 closesAt, bool closed, bool settled, address winner, uint64 price, uint256 bids)
    {
        Lot storage l = _lot(id);
        return (l.item, l.reserve, l.closesAt, l.closed, l.settled, l.winner, l.price, l.bidders.length);
    }

    function escrowOf(uint256 id, address bidder) external view returns (euint64) {
        return _escrow[id][bidder];
    }

    function _lot(uint256 id) internal view returns (Lot storage) {
        if (id >= _lots.length) revert NoSuchLot();
        return _lots[id];
    }
}
