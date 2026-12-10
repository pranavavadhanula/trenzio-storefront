/**
 * TREVORI — Standalone Production HTTP Server
 * Serves static build files from dist/ and handles secure backend API endpoints.
 *
 * All auth, admin, order, Printrove and backup routes live in apiRouter.mjs so
 * the standalone server, the Vite dev middleware and Vercel functions share one
 * implementation.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApiRequest } from './apiRouter.mjs';
import {
  getPrintroveSettings,
  isPrintroveConfigured,
  syncAllActivePrintroveOrders,
  syncPrintroveCatalogToDb,
} from './printrove.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DIST_DIR = path.resolve(__dirname, '../dist');
const PORT = process.env.PORT || 5173;

const MIME_TYPES = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 10 * 1024 * 1024) reject(new Error('Payload too large'));
    });
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const url = req.url?.split('?')[0] || '/';

  // API ROUTES
  if (url.startsWith('/api/')) {
    try {
      const handled = await handleApiRequest(req, res);
      if (handled) return;
    } catch (err) {
      console.error('[api] unhandled error:', err);
      sendJson(res, 500, { error: 'Internal Server Error' });
      return;
    }

    sendJson(res, 404, { error: 'Endpoint not found' });
    return;
  }

  // STATIC FILE SERVING
  let filePath = path.join(DIST_DIR, url === '/' ? 'index.html' : url);
  if (!fs.existsSync(filePath)) {
    filePath = path.join(DIST_DIR, 'index.html'); // SPA fallback
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(500);
      res.end('Server Error');
    } else {
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content, 'utf-8');
    }
  });
});

server.listen(PORT, () => {
  console.log(`TREVORI AI Production Server listening on http://localhost:${PORT}`);

  // Automatic background synchronization for standalone Node deployments.
  if (isPrintroveConfigured() && process.env.DISABLE_BACKGROUND_SYNC !== 'true') {
    let pollTimer = null;
    const scheduleNextPoll = async () => {
      let intervalMs = 120_000;
      try {
        const settings = await getPrintroveSettings();
        intervalMs = Math.max(30_000, Math.min(3_600_000, (settings.pollIntervalSeconds || 120) * 1000));
      } catch {
        /* use default interval */
      }
      pollTimer = setTimeout(async () => {
        try {
          await syncPrintroveCatalogToDb({ reason: 'scheduled_poll' }).catch(() => null);
          await syncAllActivePrintroveOrders().catch(() => null);
        } finally {
          scheduleNextPoll();
        }
      }, intervalMs);
      if (typeof pollTimer.unref === 'function') pollTimer.unref();
    };

    // Warm catalog right after startup without blocking HTTP listen
    setTimeout(() => {
      syncPrintroveCatalogToDb({ reason: 'startup_warm' })
        .catch(() => null)
        .finally(() => scheduleNextPoll());
    }, 1500).unref?.();
  }
});
