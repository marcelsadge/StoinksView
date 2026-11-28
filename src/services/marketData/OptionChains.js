/**
 * Option chains from the StoinksView server (`GET /api/market/options/:symbol?date=`), backed by
 * Yahoo Finance. Results are cached briefly and identical concurrent requests share one fetch.
 */

/** @typedef {import('../../../../server/yahooOptions.js').OptionChain} OptionChain */
/** @typedef {import('../../../../server/yahooOptions.js').OptionContract} OptionContract */

const CACHE_MS = 15_000;
const TIMEOUT_MS = 12_000;

/** @type {Map<string, { value: OptionChain, fetchedAt: number }>} */
const cache = new Map();
/** @type {Map<string, Promise<OptionChain>>} */
const inflight = new Map();

/**
 * The chain for one expiration of a symbol.
 * @param {string} symbol
 * @param {number | null} [expiration] Expiration in epoch ms (as listed in `expirations`), or null for the nearest.
 * @returns {Promise<OptionChain>}
 * @throws {Error} With the server's message (and `status`) when the symbol has no options or the request failed.
 */
export function fetchOptionChain(symbol, expiration = null) {
  const key = `${symbol}|${expiration ?? ''}`;
  const entry = cache.get(key);
  if (entry && Date.now() - entry.fetchedAt < CACHE_MS) return Promise.resolve(entry.value);
  if (!inflight.has(key)) {
    const query = expiration ? `?date=${Math.round(expiration / 1000)}` : '';
    const request = fetch(`/api/market/options/${encodeURIComponent(symbol)}${query}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok) {
          throw Object.assign(new Error(body?.error || `Request failed (HTTP ${response.status})`), { status: response.status });
        }
        cache.set(key, { value: body, fetchedAt: Date.now() });
        return /** @type {OptionChain} */ (body);
      })
      .catch((error) => {
        if (error.name === 'TimeoutError') throw new Error('The options request timed out');
        throw error;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, request);
  }
  return inflight.get(key);
}

/**
 * Midpoint of bid and ask, falling back to whichever side exists, then the last trade.
 * @param {OptionContract} contract
 * @returns {number | null}
 */
export function midPrice(contract) {
  const { bid, ask, last } = contract;
  if (bid > 0 && ask > 0) return Math.round(((bid + ask) / 2) * 100) / 100;
  if (ask > 0) return ask;
  if (bid > 0) return bid;
  return last > 0 ? last : null;
}
