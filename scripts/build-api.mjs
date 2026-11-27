import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';

mkdirSync('api', { recursive: true });

await build({
  entryPoints: ['src/server/vercelHandler.ts'],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  packages: 'external',
  outfile: 'api/[...path].mjs',
});

console.log('[build-api] Bundled Vercel serverless function -> api/[...path].mjs');
