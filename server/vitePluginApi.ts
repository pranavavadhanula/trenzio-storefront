import type { Plugin, ViteDevServer, PreviewServer } from 'vite';
import { handleApiRequest as handleSharedApiRequest } from './apiRouter.mjs';

export function trevoriApiPlugin(_apiKey?: string): Plugin {
  const handleApiRequest = async (req: any, res: any, next: any) => {
    const url = req.url?.split('?')[0];

    if (!url?.startsWith('/api/')) {
      return next();
    }

    // All API routes (auth, admin, orders, Shopify, Printrove, AI, backup) live in
    // server/apiRouter.mjs so Vite dev/preview, standalone Node and Vercel share one engine.
    try {
      const handled = await handleSharedApiRequest(req, res);
      if (handled) return;
    } catch (err: any) {
      console.error('[API Router Error]', err);
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Internal Server Error' }));
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: 'Endpoint not found' }));
  };

  return {
    name: 'trevori-api-middleware',
    configureServer(server: ViteDevServer) {
      server.middlewares.use(handleApiRequest);
    },
    configurePreviewServer(server: PreviewServer) {
      server.middlewares.use(handleApiRequest);
    },
  };
}
