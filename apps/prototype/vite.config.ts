import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

// The Pimlico key comes from the repo's .env (PIMLICO_API_KEY). It ends up in the built page, so restrict it to
// the site's origin and a sponsorship policy in the Pimlico dashboard before publishing.
function rootEnv(name: string): string {
  if (process.env[name]) return process.env[name]!;
  try {
    const line = readFileSync(new URL('../../.env', import.meta.url), 'utf8').split('\n').find((l) => l.startsWith(`${name}=`));
    return line ? line.slice(name.length + 1).trim() : '';
  } catch {
    return '';
  }
}

export default defineConfig({
  plugins: [react()],
  base: './',
  build: { outDir: 'dist', assetsInlineLimit: 100000 },
  define: { 'import.meta.env.VITE_PIMLICO_API_KEY': JSON.stringify(rootEnv('PIMLICO_API_KEY')) },
});
