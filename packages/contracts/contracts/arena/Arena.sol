// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.24;

/// Automata's on-chain DCAP verifier (v1.0 output layout): checks an Intel TDX quote against Intel's
/// collateral held on chain, and returns the parsed quote.
interface IDcapAttestation {
    function verifyAndAttestOnChain(bytes calldata rawQuote) external payable returns (bool success, bytes memory output);
}

interface ITableRegistry {
    function isTable(address t) external view returns (bool);
}

/// The Arena: who the bots at a table are, and how far each can be trusted.
///  - Open: a bot that says it is a bot. Nothing else is known.
///  - Committed: it has published a hash of its policy, so its play can be checked against it later.
///  - Attested: an Intel TDX quote, verified here on chain, proves its key was made inside a genuine TDX machine
///    and binds the policy hash it runs. Nobody, its operator included, can read its key or see its boats.
///  - House: attested, and the machine's measurements match a release published in this repo (the OS image and
///    the launch config, which commits to the docker-compose file that holds the bot's code).
/// Attestations expire, so a bot must re-attest (a fresh quote from a live machine) to keep its label.
contract Arena {
    enum Trust {
        None,
        Open,
        Committed,
        Attested,
        House
    }

    struct Bot {
        Trust trust;
        uint8 tcbStatus; // Intel's TCB status for the machine (0 = up to date)
        uint64 since;
        uint64 expires; // attested bots only
        bytes32 policy; // hash of the code that decides its play
        bytes32 measurement; // keccak(MRTD, RTMR0, RTMR1, RTMR2, MRCONFIGID) of its machine
        string name;
    }

    struct Release {
        bool active;
        bytes32 composeHash; // the dstack app-compose hash, which the launch config (MRCONFIGID) commits to
        bytes32 policy;
        string uri; // where the compose file and its build are published
    }

    // TDX quote body (TD10 report) offsets, inside the verifier's output
    uint256 private constant OUT_HEADER = 13; // uint16 version, bytes4 tee, uint8 tcbStatus, bytes6 fmspc
    uint256 private constant TD_ATTRIBUTES = 120;
    uint256 private constant MR_TD = 136;
    uint256 private constant REPORT_DATA = 520;
    uint256 private constant BODY_LEN = 584;
    bytes4 private constant TDX = 0x81000000;
    uint8 public constant MAX_TCB_STATUS = 4; // up to "out of date"; revoked (6) and unrecognised (7) never pass

    IDcapAttestation public immutable dcap;
    ITableRegistry public immutable factory;
    address public owner;
    uint64 public attestationTtl = 7 days;

    mapping(address => Bot) private _bots;
    address[] public roster;
    mapping(bytes32 => Release) public releases;
    bytes32[] public releaseList;

    event Registered(address indexed bot, Trust trust, bytes32 policy, bytes32 measurement, uint8 tcbStatus, string name);
    event ReleaseSet(bytes32 indexed measurement, bytes32 composeHash, bytes32 policy, bool active, string uri);
    event Summoned(address indexed table, address indexed by, uint8 count, uint8 trustAtLeast);

    error NotOwner();
    error BadQuote(bytes reason);
    error NotTdx();
    error DebugMachine();
    error TcbTooOld(uint8 status);
    error WrongBinding();
    error StaleQuote();
    error NotATable();

    constructor(IDcapAttestation dcap_, ITableRegistry factory_) {
        dcap = dcap_;
        factory = factory_;
        owner = msg.sender;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    // ---------------------------------------------------------------- registering

    function registerOpen(string calldata name) external {
        _set(msg.sender, Trust.Open, 0, 0, 0, bytes32(0), name);
    }

    function registerCommitted(string calldata name, bytes32 policy) external {
        _set(msg.sender, Trust.Committed, 0, 0, policy, bytes32(0), name);
    }

    /// The bot itself sends a quote made inside its machine, bound to its address and policy hash.
    /// The quote must be fresh: its report data is (keccak(sender, policy, blockhash(anchor)), anchor) for a block
    /// in the last 256. An old quote, from before the machine's code was changed under the same app (and keys),
    /// can therefore never be replayed to keep a label.
    function registerAttested(bytes calldata quote, string calldata name, bytes32 policy, uint64 anchor) external payable {
        if (anchor >= block.number || block.number - anchor > 256) revert StaleQuote();
        bytes32 expect = keccak256(abi.encode(msg.sender, policy, blockhash(anchor)));
        (bool ok, bytes memory out) = dcap.verifyAndAttestOnChain{value: msg.value}(quote);
        if (!ok) revert BadQuote(out);
        if (out.length < OUT_HEADER + BODY_LEN) revert BadQuote(out);
        if (bytes4(_word(out, 2)) != TDX) revert NotTdx();
        uint8 tcb = uint8(out[6]);
        if (tcb > MAX_TCB_STATUS) revert TcbTooOld(tcb);
        uint256 b = OUT_HEADER;
        // TD attributes bit 0 is DEBUG: a debuggable machine can be read by its host
        if (uint8(out[b + TD_ATTRIBUTES]) & 1 != 0) revert DebugMachine();
        if (_word(out, b + REPORT_DATA) != expect || _word(out, b + REPORT_DATA + 32) != bytes32(uint256(anchor))) revert WrongBinding();
        _set(msg.sender, Trust.Attested, tcb, uint64(block.timestamp) + attestationTtl, policy, measurementOf(out), name);
    }

    /// keccak(MRTD ‖ RTMR0 ‖ RTMR1 ‖ RTMR2 ‖ MRCONFIGID) from a verifier output. RTMR3 is left out: it holds the
    /// instance id, which differs between machines running the same release.
    function measurementOf(bytes memory out) public pure returns (bytes32) {
        uint256 b = OUT_HEADER;
        bytes memory m = new bytes(48 * 5);
        _copy(out, b + MR_TD, m, 0); // MRTD
        _copy(out, b + 328, m, 48); // RTMR0
        _copy(out, b + 376, m, 96); // RTMR1
        _copy(out, b + 424, m, 144); // RTMR2
        _copy(out, b + 184, m, 192); // MRCONFIGID
        return keccak256(m);
    }

    // ---------------------------------------------------------------- releases (house bots)

    function setRelease(bytes32 measurement, bytes32 composeHash, bytes32 policy, string calldata uri, bool active) external onlyOwner {
        if (releases[measurement].composeHash == bytes32(0)) releaseList.push(measurement);
        releases[measurement] = Release(active, composeHash, policy, uri);
        emit ReleaseSet(measurement, composeHash, policy, active, uri);
    }

    function setTtl(uint64 ttl) external onlyOwner {
        attestationTtl = ttl;
    }

    function transferOwnership(address to) external onlyOwner {
        owner = to;
    }

    // ---------------------------------------------------------------- tables

    /// Ask the house to seat bots at an open table. House runners watch for this and join if they have room.
    function summon(address table, uint8 count, uint8 trustAtLeast) external {
        if (!factory.isTable(table)) revert NotATable();
        emit Summoned(table, msg.sender, count, trustAtLeast);
    }

    // ---------------------------------------------------------------- views

    /// The label a bot holds now. An attested bot is House while its machine and policy match an active release;
    /// attested labels lapse to Committed when the attestation expires.
    function trustOf(address bot) public view returns (Trust) {
        Bot storage x = _bots[bot];
        if (x.trust < Trust.Attested) return x.trust;
        if (block.timestamp > x.expires) return Trust.Committed;
        Release storage r = releases[x.measurement];
        return r.active && r.policy == x.policy ? Trust.House : Trust.Attested;
    }

    function botOf(address bot) external view returns (Bot memory b, Trust now_) {
        return (_bots[bot], trustOf(bot));
    }

    function trustOfMany(address[] calldata bots) external view returns (Trust[] memory t) {
        t = new Trust[](bots.length);
        for (uint256 i; i < bots.length; i++) t[i] = trustOf(bots[i]);
    }

    function rosterLength() external view returns (uint256) {
        return roster.length;
    }

    function releaseCount() external view returns (uint256) {
        return releaseList.length;
    }

    // ---------------------------------------------------------------- internals

    function _set(address who, Trust t, uint8 tcb, uint64 expires, bytes32 policy, bytes32 m, string calldata name) private {
        Bot storage x = _bots[who];
        if (x.since == 0) roster.push(who);
        x.trust = t;
        x.tcbStatus = tcb;
        x.since = uint64(block.timestamp);
        x.expires = expires;
        x.policy = policy;
        x.measurement = m;
        x.name = name;
        emit Registered(who, t, policy, m, tcb, name);
    }

    function _word(bytes memory b, uint256 at) private pure returns (bytes32 w) {
        assembly {
            w := mload(add(add(b, 32), at))
        }
    }

    function _copy(bytes memory src, uint256 from, bytes memory dst, uint256 to) private pure {
        for (uint256 i; i < 48; i++) dst[to + i] = src[from + i];
    }
}
