/**
 * 24/7 stock futures prices from the StoinksView server (`GET /api/market/futures/:symbol`, backed
 * by Hyperliquid's stock perpetual futures, which keep trading over weekends and holidays).
 *
 * Unlike the after-hours price (the last trade in the extended session), this is a live market
 * price while Nasdaq/NYSE are closed. The server answers null during the regular session and for
 * tickers without a futures market; any failure also resolves to null, so the UI shows nothing.
 */

/**
 * @typedef {object} FuturesQuote
 * @property {number} price Mark price.
 * @property {number} time Epoch milliseconds.
 * @property {number} change Versus the stock's latest regular-session price.
 * @property {number} changePct Change in percent.
 * @property {string} market Market id, e.g. `xyz:AAPL`.
 * @property {string} venue Exchange display name.
 */

const CACHE_MS = 15_000;
const TIMEOUT_MS = 10_000;

export class StockFutures {
  /** @type {Map<string, { value: FuturesQuote | null, fetchedAt: number }>} */
  #cache = new Map();
  /** @type {Map<string, Promise<FuturesQuote | null>>} Requests in progress, shared by identical callers. */
  #inflight = new Map();

  /**
   * The current futures price for a stock.
   * @param {string} symbol Ticker symbol.
   * @returns {Promise<FuturesQuote | null>} Null when unavailable.
   */
  get(symbol) {
    const entry = this.#cache.get(symbol);
    if (entry && Date.now() - entry.fetchedAt < CACHE_MS) return Promise.resolve(entry.value);
    if (!this.#inflight.has(symbol)) {
      const request = this.#load(symbol).finally(() => this.#inflight.delete(symbol));
      this.#inflight.set(symbol, request);
    }
    return this.#inflight.get(symbol);
  }

  /** Forget everything (e.g. after switching data modes). */
  clear() {
    this.#cache.clear();
  }

  /**
   * @param {string} symbol
   * @returns {Promise<FuturesQuote | null>}
   */
  async #load(symbol) {
    let value = null;
    try {
      const response = await fetch(`/api/market/futures/${encodeURIComponent(symbol)}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) value = StockFutures.normalize((await response.json())?.futures);
    } catch {
      // unavailable → show nothing
    }
    this.#cache.set(symbol, { value, fetchedAt: Date.now() });
    return value;
  }

  /**
   * Validate the server's payload.
   * @param {any} raw
   * @returns {FuturesQuote | null}
   */
  static normalize(raw) {
    if (!raw || !Number.isFinite(raw.price) || raw.price <= 0) return null;
    return {
      price: raw.price,
      time: Number.isFinite(raw.time) ? raw.time : Date.now(),
      change: Number.isFinite(raw.change) ? raw.change : 0,
      changePct: Number.isFinite(raw.changePct) ? raw.changePct : 0,
      market: String(raw.market ?? ''),
      venue: String(raw.venue ?? ''),
    };
  }
}
