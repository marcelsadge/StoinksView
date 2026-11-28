import { sendJson } from './httpUtils.js';
import { getChart, getQuotes } from './yahooFinance.js';
import { getGlobalM2 } from './globalM2.js';
import { getExtendedHours } from './afterHours.js';
import { getStockFutures } from './stockFutures.js';
import { getOptionChain } from './yahooOptions.js';
import { getTradingViewChart, getTradingViewQuotes, isTradingViewSymbol } from './tradingViewMarket.js';

/**
 * Market data routes (data from Yahoo Finance via yahooFinance.js; Treasury yields and the US
 * interest rate from TradingView via tradingViewMarket.js, in the same response shapes):
 *   GET /api/market/chart/:symbol?range=1d&interval=5m   → bars + quote fields for one symbol
 *   GET /api/market/quotes?symbols=AAPL,MSFT&range=1d     → quotes + sparkline closes for many symbols
 *   GET /api/market/extended/:symbol                    → pre-market / after-hours price, or null
 *   GET /api/market/futures/:symbol                     → 24/7 stock futures price (Hyperliquid), or null
 *   GET /api/market/options/:symbol?date=SECONDS        → option chain for one expiration (nearest by default)
 *   GET /api/macro/global-m2                             → daily Global M2 in USD (TradingView + Yahoo FX)
 */
const VALID_RANGES = new Set(['1d', '5d', '1mo', '3mo', '6mo', 'ytd', '1y', '2y', '5y', '10y', 'max']);
const VALID_INTERVALS = new Set(['1m', '2m', '5m', '15m', '30m', '60m', '90m', '1h', '1d', '5d', '1wk', '1mo', '3mo']);
const SYMBOL_PATTERN = /^[A-Z0-9.\-^=]{1,15}$/;
const MAX_SYMBOLS = 100;

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

/**
 * Read and validate `range` and `interval` from the query string.
 * @param {URL} url
 * @param {{ range: string, interval: string }} defaults Used for missing parameters.
 * @returns {{ range: string, interval: string } | null} Null if either value isn't allowed.
 */
function readRange(url, defaults) {
  const range = url.searchParams.get('range') ?? defaults.range;
  const interval = url.searchParams.get('interval') ?? defaults.interval;
  return VALID_RANGES.has(range) && VALID_INTERVALS.has(interval) ? { range, interval } : null;
}

/**
 * Pass an upstream failure on with a matching status: 404, 429 and 504 are kept, anything else is 502.
 * @param {ServerResponse} res
 * @param {Error & { status?: number }} error
 */
function sendUpstreamError(res, error) {
  const status = error.status === 404 ? 404 : error.status === 429 ? 429 : error.status === 504 ? 504 : 502;
  sendJson(res, status, { error: error.message });
}

/**
 * `GET /api/market/chart/:symbol` → bars and quote fields. 400 for an invalid symbol, range or interval.
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {URL} url Parsed request URL.
 * @returns {Promise<void>}
 */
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
    const load = isTradingViewSymbol(symbol) ? getTradingViewChart : getChart;
    sendJson(res, 200, await load(symbol, params.range, params.interval));
  } catch (error) {
    sendUpstreamError(res, error);
  }
}

/**
 * `GET /api/market/quotes?symbols=A,B,…` → quotes and sparklines for 1–100 symbols.
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {URL} url Parsed request URL.
 * @returns {Promise<void>}
 */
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
    const tradingView = symbols.filter(isTradingViewSymbol);
    const yahoo = symbols.filter((s) => !isTradingViewSymbol(s));
    const [fromYahoo, fromTradingView] = await Promise.all([
      yahoo.length ? getQuotes(yahoo, params.range, params.interval) : { quotes: {}, missing: [], failed: {} },
      tradingView.length ? getTradingViewQuotes(tradingView, params.range, params.interval) : { quotes: {}, missing: [], failed: {} },
    ]);
    const result = {
      quotes: { ...fromYahoo.quotes, ...fromTradingView.quotes },
      missing: [...fromYahoo.missing, ...fromTradingView.missing],
      failed: { ...fromYahoo.failed, ...fromTradingView.failed },
    };
    if (!Object.keys(result.quotes).length && Object.keys(result.failed).length) {
      return sendUpstreamError(res, new Error(Object.values(result.failed)[0]));
    }
    sendJson(res, 200, result);
  } catch (error) {
    sendUpstreamError(res, error);
  }
}

/**
 * `GET /api/market/extended/:symbol` → `{ extended: ExtendedHoursQuote | null }`. Null during regular
 * hours and for symbols without extended-hours trading (including TradingView-only symbols).
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {URL} url Parsed request URL.
 * @returns {Promise<void>}
 */
export async function handleExtended(req, res, url) {
  const symbol = readSymbol(req, res, url, '/api/market/extended/');
  if (!symbol) return;
  if (isTradingViewSymbol(symbol)) return sendJson(res, 200, { extended: null });
  try {
    sendJson(res, 200, { extended: await getExtendedHours(symbol) });
  } catch (error) {
    sendUpstreamError(res, error);
  }
}

/**
 * `GET /api/market/futures/:symbol` → `{ futures: StockFuturesQuote | null }`. Null during the
 * regular session and for tickers without a live stock-futures market.
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {URL} url Parsed request URL.
 * @returns {Promise<void>}
 */
export async function handleFutures(req, res, url) {
  const symbol = readSymbol(req, res, url, '/api/market/futures/');
  if (!symbol) return;
  if (isTradingViewSymbol(symbol)) return sendJson(res, 200, { futures: null });
  try {
    sendJson(res, 200, { futures: await getStockFutures(symbol) });
  } catch (error) {
    sendUpstreamError(res, error);
  }
}

/**
 * `GET /api/market/options/:symbol?date=<epoch seconds>` → the option chain for one expiration
 * (the nearest one when `date` is missing), plus the underlying price and every expiration date.
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {URL} url Parsed request URL.
 * @returns {Promise<void>}
 */
export async function handleOptions(req, res, url) {
  const symbol = readSymbol(req, res, url, '/api/market/options/');
  if (!symbol) return;
  const rawDate = url.searchParams.get('date');
  const date = rawDate === null || rawDate === '' ? null : Number(rawDate);
  if (date !== null && !(Number.isInteger(date) && date > 0)) return sendJson(res, 400, { error: 'Invalid date' });
  if (isTradingViewSymbol(symbol)) return sendJson(res, 404, { error: `No options found for ${symbol}` });
  try {
    sendJson(res, 200, await getOptionChain(symbol, date));
  } catch (error) {
    sendUpstreamError(res, error);
  }
}

/**
 * Validate the method and read the upper-case symbol after `prefix`; answers 405/400 itself.
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {URL} url
 * @param {string} prefix Path before the symbol.
 * @returns {string | null} Null when a response was already sent.
 */
function readSymbol(req, res, url, prefix) {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return null;
  }
  let symbol = '';
  try {
    symbol = decodeURIComponent(url.pathname.slice(prefix.length)).trim().toUpperCase();
  } catch {
    // falls through to the 400 below
  }
  if (!SYMBOL_PATTERN.test(symbol)) {
    sendJson(res, 400, { error: 'Invalid symbol' });
    return null;
  }
  return symbol;
}

/**
 * `GET /api/macro/global-m2` → monthly Global M2 totals in US dollars (see globalM2.js).
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @returns {Promise<void>}
 */
export async function handleGlobalM2(req, res) {
  if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
  try {
    sendJson(res, 200, await getGlobalM2());
  } catch (error) {
    sendUpstreamError(res, error);
  }
}
