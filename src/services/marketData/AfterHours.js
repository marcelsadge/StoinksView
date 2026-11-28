/**
 * Pre-market / after-hours prices from the StoinksView server (`GET /api/market/extended/:symbol`,
 * backed by Yahoo Finance's extended-hours bars).
 *
 * Real-time ticks also carry extended-hours prices, but only while trades are streaming. This class
 * fills the gap: it loads the last extended-hours trade when a page opens, overnight and on weekends.
 * "Unavailable" is not an error: any failure resolves to null, so the UI simply shows nothing.
 */

/** @typedef {import('./seriesUtils.js').ExtendedQuote} ExtendedQuote */

const CACHE_MS = 15_000;
const TIMEOUT_MS = 8_000;

export class AfterHours {
  /** @type {Map<string, { value: ExtendedQuote | null, fetchedAt: number }>} */
  #cache = new Map();
  /** @type {Map<string, Promise<ExtendedQuote | null>>} Requests in progress, shared by identical callers. */
  #inflight = new Map();

  /**
   * The latest extended-hours price for a symbol.
   * @param {string} symbol Ticker symbol.
   * @returns {Promise<ExtendedQuote | null>} Null during regular hours, for symbols without
   *   extended-hours trading, or when the request failed.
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
   * @returns {Promise<ExtendedQuote | null>}
   */
  async #load(symbol) {
    let value = null;
    try {
      const response = await fetch(`/api/market/extended/${encodeURIComponent(symbol)}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.ok) value = AfterHours.normalize((await response.json())?.extended);
    } catch {
      // unavailable → show nothing
    }
    this.#cache.set(symbol, { value, fetchedAt: Date.now() });
    return value;
  }

  /**
   * Validate the server's payload.
   * @param {any} raw
   * @returns {ExtendedQuote | null}
   */
  static normalize(raw) {
    if (!raw || (raw.session !== 'pre' && raw.session !== 'post') || !Number.isFinite(raw.price)) return null;
    return {
      price: raw.price,
      time: Number.isFinite(raw.time) ? raw.time : Date.now(),
      session: raw.session,
      change: Number.isFinite(raw.change) ? raw.change : 0,
      changePct: Number.isFinite(raw.changePct) ? raw.changePct : 0,
    };
  }
}
