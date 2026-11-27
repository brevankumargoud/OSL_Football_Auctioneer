import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleApiRequest } from './router.ts';

/**
 * Disable Vercel's default body parser so src/server/router.ts can read and
 * validate the raw JSON stream (with its 1 MB payload safeguard) identically
 * to local Vite middleware and standalone Node HTTP execution.
 */
export const config = {
  api: {
    bodyParser: false,
  },
};

/**
 * Vercel Node.js Serverless Function catch-all entrypoint for /api/*.
 * Bundled into api/[...path].mjs during `npm run build` so all TypeScript
 * backend modules are self-contained with zero unresolved .ts imports.
 */
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  await handleApiRequest(req, res);
}
