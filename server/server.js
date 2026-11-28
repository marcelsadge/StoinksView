/**
 * StoinksView dev server (Node 18+, no dependencies).
 *   - serves the front end from /public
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
 * Usage: npm start   (or: node server/server.js)   Options: PORT=3000 HOST=127.0.0.1
 */
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSameOrigin, sendJson } from './httpUtils.js';
import { serveStatic } from './staticFiles.js';
import { handleChart, handleExtended, handleFutures, handleGlobalM2, handleOptions, handleQuotes } from './marketRoutes.js';
import { handleLlmProxy } from './llmProxy.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';

/**
 * Request router: `/api/*` (same-origin requests only) first, then static files for GET/HEAD.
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
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    await serveStatic(req, res, url, PUBLIC_DIR);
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

server.listen(PORT, HOST, () => {
  console.log(`StoinksView is running at http://localhost:${PORT}`);
});
