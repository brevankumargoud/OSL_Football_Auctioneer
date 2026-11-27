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
 * Restores the original /api/* pathname when Vercel rewrites /api/(.*) to
 * /api/index.mjs?__path=$1, and strips the internal __path query parameter
 * while preserving all original query parameters.
 */
function normalizeVercelRequestUrl(rawUrl?: string): string {
  const url = new URL(rawUrl || '/', 'http://localhost');
  const rewrittenPath = url.searchParams.get('__path');
  url.searchParams.delete('__path');

  if (
    rewrittenPath !== null &&
    (url.pathname === '/api/index.mjs' || url.pathname === '/api/index')
  ) {
    const cleanSubpath = rewrittenPath.replace(/^\/+/, '');
    url.pathname = cleanSubpath ? `/api/${cleanSubpath}` : '/api';
  }

  const search = url.searchParams.toString();
  return search ? `${url.pathname}?${search}` : url.pathname;
}

/**
 * Vercel Node.js Serverless Function entrypoint for all /api/* routes.
 * Bundled into api/index.mjs during `npm run build` so all TypeScript
 * backend modules are self-contained with zero unresolved .ts imports.
 */
export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  req.url = normalizeVercelRequestUrl(req.url);
  await handleApiRequest(req, res);
}
