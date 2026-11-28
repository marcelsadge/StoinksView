/**
 * Option chains from Yahoo Finance (`/v7/finance/options/:symbol`).
 *
 * Unlike the chart and spark endpoints, the options endpoint needs a session cookie and a matching
 * "crumb" token. We get the cookie from fc.yahoo.com, trade it for a crumb, keep both in memory and
 * fetch a new pair whenever Yahoo answers 401/403.
 */
import { UpstreamError, cached } from './yahooFinance.js';

/**
 * One contract row.
 * @typedef {object} OptionContract
 * @property {string} contractSymbol e.g. MSTR261204C00081000
 * @property {number} strike
 * @property {number | null} bid
 * @property {number | null} ask
 * @property {number | null} last
 * @property {number | null} iv Implied volatility as a fraction (0.65 = 65%), as Yahoo reports it.
 * @property {number | null} volume
 * @property {number | null} openInterest
 * @property {boolean} inTheMoney
 */

/**
 * Body of `GET /api/market/options/:symbol`.
 * @typedef {object} OptionChain
 * @property {string} symbol
 * @property {string} name
 * @property {string} currency
 * @property {number | null} price Latest underlying price.
 * @property {number | null} change
 * @property {number | null} changePercent
 * @property {number[]} expirations Every listed expiration (epoch ms, 00:00 UTC of the expiry date).
 * @property {number | null} expiration The expiration the rows below belong to (epoch ms).
 * @property {OptionContract[]} calls Sorted by strike.
 * @property {OptionContract[]} puts Sorted by strike.
 */

const HOST = 'https://query2.finance.yahoo.com';
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TIMEOUT_MS = 8_000;
const TTL = { fresh: 15_000, stale: 60_000 };

/** @type {Promise<{ cookie: string, crumb: string }> | null} */
let session = null;

/**
 * Cookie + crumb, fetched once and shared until Yahoo rejects them.
 * @returns {Promise<{ cookie: string, crumb: string }>}
 */
function getSession() {
  if (!session) {
    session = (async () => {
      const first = await fetch('https://fc.yahoo.com', {
        headers: { 'User-Agent': USER_AGENT },
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const cookie = (first.headers.getSetCookie?.() ?? [])
        .map((line) => line.split(';')[0])
        .filter(Boolean)
        .join('; ');
      if (!cookie) throw new UpstreamError('Yahoo Finance did not issue a session cookie');
      const response = await fetch(`${HOST}/v1/test/getcrumb`, {
        headers: { 'User-Agent': USER_AGENT, Cookie: cookie },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const crumb = (await response.text()).trim();
      if (!response.ok || !crumb || crumb.includes('<')) throw new UpstreamError('Could not get a Yahoo Finance crumb');
      return { cookie, crumb };
    })().catch((error) => {
      session = null;
      throw error;
    });
  }
  return session;
}

/**
 * GET the options endpoint, renewing the session once if it was rejected.
 * @param {string} symbol
 * @param {number | null} dateSec Expiration in epoch seconds, or null for the nearest one.
 * @returns {Promise<any>} Parsed JSON.
 */
async function fetchOptions(symbol, dateSec) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let response;
    try {
      const { cookie, crumb } = await getSession();
      const query = new URLSearchParams({ crumb });
      if (dateSec) query.set('date', String(dateSec));
      response = await fetch(`${HOST}/v7/finance/options/${encodeURIComponent(symbol)}?${query}`, {
        headers: { 'User-Agent': USER_AGENT, Cookie: cookie, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      if (error instanceof UpstreamError) throw error;
      if (error.name === 'TimeoutError') throw new UpstreamError('Yahoo Finance did not respond in time', 504);
      throw new UpstreamError(`Could not reach Yahoo Finance (${error.cause?.code || error.message})`);
    }
    if (response.status === 401 || response.status === 403) {
      session = null; // stale crumb: get a new one and retry once
      continue;
    }
    if (response.status === 404) throw new UpstreamError(`No options found for ${symbol}`, 404);
    if (response.status === 429) throw new UpstreamError('Yahoo Finance rate limit reached', 429);
    if (!response.ok) throw new UpstreamError(`Yahoo Finance responded with HTTP ${response.status}`);
    return response.json();
  }
  throw new UpstreamError('Yahoo Finance rejected the options request');
}

/**
 * @param {unknown} value
 * @returns {number | null}
 */
const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * @param {any} raw Yahoo contract row.
 * @returns {OptionContract}
 */
function normalizeContract(raw) {
  return {
    contractSymbol: String(raw.contractSymbol ?? ''),
    strike: num(raw.strike) ?? 0,
    bid: num(raw.bid),
    ask: num(raw.ask),
    last: num(raw.lastPrice),
    iv: num(raw.impliedVolatility),
    volume: num(raw.volume),
    openInterest: num(raw.openInterest),
    inTheMoney: Boolean(raw.inTheMoney),
  };
}

/**
 * The option chain for one expiration.
 * @param {string} symbol Upper-case ticker.
 * @param {number | null} dateSec Expiration (epoch seconds) or null for the nearest one.
 * @returns {Promise<OptionChain>}
 * @throws {UpstreamError} 404 when the symbol has no listed options.
 */
export function getOptionChain(symbol, dateSec) {
  return cached(`options|${symbol}|${dateSec ?? ''}`, TTL, async () => {
    const body = await fetchOptions(symbol, dateSec);
    const result = body?.optionChain?.result?.[0];
    const expirations = (result?.expirationDates ?? []).filter(Number.isFinite);
    if (!result || !expirations.length) throw new UpstreamError(`No options found for ${symbol}`, 404);
    const quote = result.quote ?? {};
    const block = result.options?.[0] ?? {};
    const byStrike = (a, b) => a.strike - b.strike;
    return {
      symbol: String(result.underlyingSymbol ?? symbol),
      name: String(quote.longName ?? quote.shortName ?? symbol),
      currency: String(quote.currency ?? 'USD'),
      price: num(quote.regularMarketPrice),
      change: num(quote.regularMarketChange),
      changePercent: num(quote.regularMarketChangePercent),
      expirations: expirations.map((sec) => sec * 1000),
      expiration: num(block.expirationDate) === null ? null : block.expirationDate * 1000,
      calls: (block.calls ?? []).map(normalizeContract).sort(byStrike),
      puts: (block.puts ?? []).map(normalizeContract).sort(byStrike),
    };
  });
}
