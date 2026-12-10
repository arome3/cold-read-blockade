// Local JSON-RPC forwarder.
// 1. For machines where outbound HTTPS must go through a proxy that Hardhat ignores: run with
//    NODE_USE_ENV_PROXY=1 so fetch() honours HTTPS_PROXY.
// 2. Read-your-writes on load-balanced public RPCs: it remembers the highest block it has seen and pins every
//    "latest" read to that block, retrying while a lagging node has not reached it yet.
// Usage: node tools/rpc/forward.mjs [port] [upstream]
import http from "node:http";

const port = Number(process.argv[2] ?? 8545);
const upstream = process.argv[3] ?? "https://ethereum-sepolia-rpc.publicnode.com";
let highest = 0n;
const PIN = new Set(["eth_call", "eth_estimateGas", "eth_getBalance", "eth_getCode", "eth_getStorageAt"]);
const ONE_ARG = new Set(["eth_call", "eth_estimateGas"]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function note(result) {
  if (!result) return;
  const n = typeof result === "string" ? result : result.blockNumber ?? result.number;
  if (typeof n === "string" && n.startsWith("0x")) {
    const v = BigInt(n);
    if (v > highest) highest = v;
  }
}

async function send(body) {
  const r = await fetch(upstream, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return r.json();
}

let refreshed = 0;
async function one(req) {
  // writes may land through other routes (a bundler): look at the head again before pinning a read to it
  if (PIN.has(req.method) && Date.now() - refreshed > 4000) {
    refreshed = Date.now();
    note((await send({ jsonrpc: "2.0", id: 0, method: "eth_blockNumber", params: [] })).result);
  }
  const pinned = PIN.has(req.method) && highest > 0n;
  if (pinned) {
    const params = [...(req.params ?? [])];
    const last = params.length - 1;
    if (params[last] === "latest" || params[last] === "pending" || params[last] === undefined || (ONE_ARG.has(req.method) && params.length === 1)) {
      if (ONE_ARG.has(req.method) && params.length === 1) params.push("0x" + highest.toString(16));
      else params[last] = "0x" + highest.toString(16);
      req = { ...req, params };
    }
  }
  for (let attempt = 0; ; attempt++) {
    const res = await send(req);
    const msg = res?.error?.message ?? "";
    if (pinned && attempt < 20 && /header not found|unknown block|block not found|missing trie node|after last accepted/i.test(msg)) {
      await sleep(1500);
      continue;
    }
    if (req.method === "eth_blockNumber" || req.method === "eth_getTransactionReceipt" || req.method === "eth_getBlockByNumber") note(res.result);
    return res;
  }
}

http
  .createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    try {
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const out = Array.isArray(body) ? await Promise.all(body.map(one)) : await one(body);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32000, message: String(e) } }));
    }
  })
  .listen(port, "127.0.0.1", () => console.log(`forwarding http://127.0.0.1:${port} -> ${upstream} (reads pinned to the newest block seen)`));
