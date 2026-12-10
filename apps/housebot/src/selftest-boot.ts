// Settings the shared chain code reads at build time in the browser, filled from the environment here.
(globalThis as any).__HOUSE_ENV = {
  VITE_PIMLICO_API_KEY: process.env.PIMLICO_API_KEY,
  VITE_SEPOLIA_RPC: process.env.SEPOLIA_RPC ?? 'https://ethereum-sepolia-rpc.publicnode.com',
};
await import('./selftest');
