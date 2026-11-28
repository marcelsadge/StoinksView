import { sendJson } from './httpUtils.js';
import { getChart, getQuotes } from './yahooFinance.js';

/**
 * Market data routes (data from Yahoo Finance via yahooFinance.js):
 *   GET /api/market/chart/:symbol?range=1d&interval=5m   → bars + quote fields for one symbol
 *   GET /api/market/quotes?symbols=AAPL,MSFT&range=1d     → quotes + sparkline closes for many symbols
 */
const VALID_RANGES = new Set(['1d', '5d', '1mo', '3mo', '6mo', 'ytd', '1y', '2y', '5y', '10y', 'max']);
const VALID_INTERVALS = new Set(['1m', '2m', '5m', '15m', '30m', '60m', '90m', '1h', '1d', '5d', '1wk', '1mo', '3mo']);
const SYMBOL_PATTERN = /^[A-Z0-9.\-^=]{1,15}$/;
const MAX_SYMBOLS = 100;

function readRange(url, defaults) {
  const range = url.searchParams.get('range') ?? defaults.range;
  const interval = url.searchParams.get('interval') ?? defaults.interval;
  return VALID_RANGES.has(range) && VALID_INTERVALS.has(interval) ? { range, interval } : null;
}

function sendUpstreamError(res, error) {
  const status = error.status === 404 ? 404 : error.status === 429 ? 429 : error.status === 504 ? 504 : 502;
  sendJson(res, status, { error: error.message });
}

export async function handleChart(req, res, url) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  let symbol;
  try {
    symbol = decodeURIComponent(url.pathname.slice('/api/market/chart/'.length)).trim().toUpperCase();
  } catch {
    return sendJson(res, 400, { error: 'Invalid symbol' });
  }
  if (!SYMBOL_PATTERN.test(symbol)) return sendJson(res, 400, { error: 'Invalid symbol' });
  const params = readRange(url, { range: '1d', interval: '5m' });
  if (!params) return sendJson(res, 400, { error: 'Invalid range or interval' });

  try {
    sendJson(res, 200, await getChart(symbol, params.range, params.interval));
  } catch (error) {
    sendUpstreamError(res, error);
  }
}

export async function handleQuotes(req, res, url) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  const symbols = (url.searchParams.get('symbols') ?? '')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (!symbols.length || symbols.length > MAX_SYMBOLS || !symbols.every((s) => SYMBOL_PATTERN.test(s))) {
    return sendJson(res, 400, { error: `Pass 1–${MAX_SYMBOLS} valid symbols, e.g. ?symbols=AAPL,MSFT` });
  }
  const params = readRange(url, { range: '1d', interval: '5m' });
  if (!params) return sendJson(res, 400, { error: 'Invalid range or interval' });

  try {
    sendJson(res, 200, await getQuotes(symbols, params.range, params.interval));
  } catch (error) {
    sendUpstreamError(res, error);
  }
}
