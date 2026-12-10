// Bundles the house bot into one file. The browser client's chain code is reused as is: its Zama relayer is
// swapped for the Node one, and its build-time settings come from the process environment.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  external: ['viem', 'viem/*', '@zama-fhe/sdk', '@zama-fhe/sdk/*'],
  alias: { '@zama-fhe/sdk/web': here('./src/node-relayer.ts') },
  define: { 'import.meta.env': 'globalThis.__HOUSE_ENV' },
  legalComments: 'none',
  minify: true, // the bundle rides in the compose file, which Phala caps at 200 KB
  logLevel: 'info',
};
await build({ ...common, entryPoints: [here('./src/boot.ts')], outfile: here('./dist/housebot.mjs') });
await build({ ...common, entryPoints: [here('./src/selftest-boot.ts')], outfile: here('./dist/selftest.mjs') });
