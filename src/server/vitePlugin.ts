import { loadEnv, type Plugin, type ViteDevServer, type PreviewServer } from 'vite';
import { handleApiRequest } from './router.ts';

function injectServerEnv(mode: string, root: string) {
  const env = loadEnv(mode, root, '');
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

/**
 * Vite plugin that attaches the OSL backend API middleware directly to Vite dev
 * and preview servers. This enables same-origin /api/* calls from the frontend
 * without requiring cross-origin proxy configuration or separate server processes during development.
 */
export function oslApiPlugin(): Plugin {
  return {
    name: 'osl-api-server-middleware',
    configureServer(server: ViteDevServer) {
      injectServerEnv(server.config.mode, server.config.root);
      server.middlewares.use(async (req, res, next) => {
        if (req.url && req.url.startsWith('/api')) {
          await handleApiRequest(req, res);
        } else {
          next();
        }
      });
    },
    configurePreviewServer(server: PreviewServer) {
      injectServerEnv(server.config.mode, server.config.root);
      server.middlewares.use(async (req, res, next) => {
        if (req.url && req.url.startsWith('/api')) {
          await handleApiRequest(req, res);
        } else {
          next();
        }
      });
    },
  };
}
