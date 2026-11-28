/**
 * StoinksView server (Node 20.19+).
 *   - serves the React front end: the built app from /dist, or (with --dev) the sources in /src
 *     through Vite's dev middleware, with hot reload
 *   - GET  /api/health                 → feature detection for the front end
 *   - GET  /api/market/chart/:symbol   → price bars for one symbol (Yahoo Finance)
 *   - GET  /api/market/quotes?symbols= → batch quotes + sparklines (Yahoo Finance)
 *   - GET  /api/market/extended/:symbol → pre-market / after-hours price (Yahoo Finance)
 *   - GET  /api/market/futures/:symbol  → 24/7 stock futures price (Hyperliquid)
 *   - GET  /api/market/options/:symbol → option chain for one expiration (Yahoo Finance)
 *   - GET  /api/macro/global-m2       → monthly Global M2 in USD (TradingView + Yahoo FX)
 *   - ANY  /api/llm/*                  → proxy to your local model server
 * Real-time ticks don't go through here: the browser connects to Yahoo's streamer directly.
 *
 * Usage: npm start (build, then serve)  ·  npm run dev (Vite dev middleware, hot reload)
 *        node server/server.js [--dev]   Options: PORT=3000 HOST=127.0.0.1
 */
import { existsSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSameOrigin, sendJson } from './httpUtils.js';
import { serveStatic } from './staticFiles.js';
import { handleChart, handleExtended, handleFutures, handleGlobalM2, handleOptions, handleQuotes } from './marketRoutes.js';
import { handleLlmProxy } from './llmProxy.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const DEV = process.argv.includes('--dev');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

/** @type {import('vite').ViteDevServer | null} Vite in middleware mode (only with --dev). */
let vite = null;

/**
 * Request router: `/api/*` (same-origin requests only) first, then the front end for GET/HEAD
 * (Vite's dev middleware with --dev, otherwise the built files in dist/).
 * Unhandled errors become a 500 (or a dropped connection if the response already started).
 */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  try {
    if (url.pathname.startsWith('/api/')) {
      if (!isSameOrigin(req)) return sendJson(res, 403, { error: 'Cross-origin requests are not allowed.' });
      if (url.pathname === '/api/health') {
        return sendJson(res, 200, { ok: true, name: 'stoinksview', features: { market: true, quotes: true, llm: true } });
      }
      if (url.pathname.startsWith('/api/market/chart/')) return await handleChart(req, res, url);
      if (url.pathname.startsWith('/api/market/extended/')) return await handleExtended(req, res, url);
      if (url.pathname.startsWith('/api/market/futures/')) return await handleFutures(req, res, url);
      if (url.pathname.startsWith('/api/market/options/')) return await handleOptions(req, res, url);
      if (url.pathname === '/api/market/quotes') return await handleQuotes(req, res, url);
      if (url.pathname === '/api/macro/global-m2') return await handleGlobalM2(req, res);
      if (url.pathname.startsWith('/api/llm/')) return await handleLlmProxy(req, res, url);
      return sendJson(res, 404, { error: 'Not found' });
    }
    if (vite) {
      vite.middlewares(req, res, () => {
        if (!res.headersSent) res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found');
      });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    await serveStatic(req, res, url, DIST_DIR);
  } catch (error) {
    console.error('[server]', error);
    if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
    else res.destroy();
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Pick another one, e.g.  PORT=3001 npm start  (PowerShell: $env:PORT=3001; npm start)`);
    process.exit(1);
  }
  throw error;
});

if (DEV) {
  const { createServer } = await import('vite');
  vite = await createServer({
    root: ROOT_DIR,
    appType: 'spa',
    server: { middlewareMode: true, hmr: { server } },
  });
} else if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
  console.error('No build found in dist/. Run "npm start" (builds first), or "npm run dev" for development.');
  process.exit(1);
}

server.listen(PORT, HOST, () => {
  console.log(`StoinksView is running at http://localhost:${PORT}${DEV ? ' (dev mode, hot reload)' : ''}`);
});
