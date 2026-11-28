import { EventEmitter } from '../../core/EventEmitter.js';
import { PREFETCH_TIMEFRAMES, PRICE_STREAM_URL, getTimeframe } from '../../config.js';
import { LiveDataSource, toQuote } from './LiveDataSource.js';
import { SimulatedDataSource } from './SimulatedDataSource.js';
import { LivePriceFeed } from './LivePriceFeed.js';
import { QuoteBatcher } from './QuoteBatcher.js';
import { AfterHours } from './AfterHours.js';
import { StockFutures } from './StockFutures.js';
import { applyTick, quoteFromSeries, summarizeSeries } from './seriesUtils.js';

/** @typedef {import('./seriesUtils.js').Series} Series */
/** @typedef {import('./seriesUtils.js').Quote} Quote */
/** @typedef {import('./LivePriceFeed.js').Tick} Tick */
/** @typedef {import('./LivePriceFeed.js').FeedStatus} FeedStatus */
/** @typedef {import('../serverInfo.js').ServerCapabilities} ServerCapabilities */
/** @typedef {import('../../config.js').Timeframe} Timeframe */
/** @typedef {import('../../config.js').MarketDataMode} MarketDataMode */

/**
 * Key statistics shown under a stock's chart. Values are null when unavailable.
 * @typedef {object} StockStats
 * @property {number | null} open Today's open.
 * @property {number | null} high Today's high.
 * @property {number | null} low Today's low.
 * @property {number | null} previousClose
 * @property {number | null} volume Shares traded today.
 * @property {number | null} avgVolume Average daily volume over the last 30 sessions.
 * @property {number | null} high52 52-week high.
 * @property {number | null} low52 52-week low.
 * @property {string} currency ISO currency code.
 * @property {'live' | 'simulated'} source
 */

/**
 * Payload passed to {@link MarketDataService#watch} listeners.
 * @typedef {object} LiveUpdate
 * @property {string} symbol Ticker symbol.
 * @property {Quote} quote The updated quote.
 * @property {Tick} tick The tick that caused the update.
 * @property {string[]} timeframes Ids of the cached series the tick changed (empty for extended-hours ticks).
 */

/**
 * A cached series request.
 * @typedef {object} SeriesEntry
 * @property {Promise<Series>} promise The current (or last) load.
 * @property {Series | null} value Last successfully loaded series.
 * @property {number} expires When the entry goes stale (epoch milliseconds); 0 forces a reload.
 * @property {boolean} loading True while `promise` is pending.
 */

/** Cache lifetime of bars per timeframe; anything not listed uses {@link DEFAULT_SERIES_TTL_MS}. */
const SERIES_TTL_MS = { '1D': 30_000, '1W': 120_000, '1M': 300_000 };
const DEFAULT_SERIES_TTL_MS = 600_000;
const QUOTE_TTL_MS = 15_000;
/** Keep a tick's extended-hours price this long even if the server reports none (it may lag). */
const EXTENDED_TICK_GRACE_MS = 120_000;
const MAX_CACHED_SERIES = 300;

/**
 * Single entry point for prices.
 *   live mode (default): real data from Yahoo Finance. Bars and batch quotes come through the local
 *     server; real-time ticks are pushed over Yahoo's WebSocket and merged into everything cached.
 *     There is no silent fallback: if real data can't be loaded, callers get an error.
 *   simulated mode: offline demo prices, only when explicitly selected.
 *
 * Speed: shared in-flight requests, short-lived caches, quote batching (one request for many
 * symbols), cancellable requests, and background prefetching of the next likely timeframes.
 *
 * Events:
 * - `mode` `(mode: MarketDataMode)` after {@link MarketDataService#setMode} switches modes.
 * - `stream-status` `(status: FeedStatus)` when the real-time connection state changes.
 */
export class MarketDataService extends EventEmitter {
  /** @type {Map<string, SeriesEntry>} Keyed by `${symbol}|${timeframeId}`; insertion order is used for trimming. */
  #series = new Map();
  /** @type {Map<string, { quote: Quote, fetchedAt: number }>} */
  #quotes = new Map();
  /** @type {Map<string, Set<(update: LiveUpdate) => void>>} */
  #watchers = new Map();
  /** @type {Map<string, number>} Last cumulative day volume seen in a tick, per symbol. */
  #dayVolume = new Map();
  /** @type {Map<string, number>} When the last regular-hours tick arrived, per symbol (epoch milliseconds). */
  #lastTickAt = new Map();

  /**
   * @param {object} [options]
   * @param {MarketDataMode} [options.mode='live'] Initial data mode.
   * @param {Partial<ServerCapabilities>} [options.serverCaps] Result of the server probe; live data needs `market`.
   */
  constructor({ mode = 'live', serverCaps = {} } = {}) {
    super();
    this.mode = mode;
    this.serverCaps = serverCaps;
    this.live = new LiveDataSource();
    this.simulated = new SimulatedDataSource();
    this.batcher = new QuoteBatcher((symbols) => this.live.getQuotes(symbols));
    this.afterHours = new AfterHours();
    this.futures = new StockFutures();
    this.feed = new LivePriceFeed({ url: PRICE_STREAM_URL, pollQuotes: (symbols) => this.#pollQuotes(symbols) });
    this.feed.on('tick', (tick) => this.#onTick(tick));
    this.feed.on('status', (status) => this.emit('stream-status', status));
  }

  /** @returns {boolean} True when the Node server (bars + quotes proxy) is reachable. */
  get liveAvailable() {
    return Boolean(this.serverCaps.market);
  }

  /** @returns {FeedStatus | 'off'} Real-time connection state, or `off` in simulated mode. */
  get streamStatus() {
    return this.mode === 'live' ? this.feed.status : 'off';
  }

  /**
   * When the last regular-hours tick for a symbol arrived.
   * @param {string} symbol
   * @returns {number} Epoch milliseconds, or 0 if none yet.
   */
  lastTickAt(symbol) {
    return this.#lastTickAt.get(symbol) ?? 0;
  }

  /**
   * Switch between real and simulated prices. Clears all cached bars and quotes.
   * @param {MarketDataMode} mode
   */
  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.#series.clear();
    this.#quotes.clear();
    this.afterHours.clear();
    this.futures.clear();
    this.emit('mode', mode);
  }

  // ---- bars --------------------------------------------------------------------------------

  /**
   * Bars for a symbol/timeframe. Concurrent callers share one request; `signal` cancels only this caller.
   * Fresh cached bars resolve immediately; a failed reload keeps the previous bars cached.
   * @param {string} symbol Ticker symbol.
   * @param {string} timeframeId Timeframe id such as `1D`.
   * @param {object} [options]
   * @param {boolean} [options.force=false] Reload even if the cache is fresh.
   * @param {AbortSignal} [options.signal] Stops waiting (rejects with the abort reason) without cancelling the shared request.
   * @param {'high' | 'low' | 'auto'} [options.priority] Fetch priority hint.
   * @returns {Promise<Series>}
   * @throws {Error} `code: 'NO_SERVER'` in live mode without the Node server, or a data-source error.
   */
  getSeries(symbol, timeframeId, { force = false, signal, priority } = {}) {
    const timeframe = getTimeframe(timeframeId);
    const key = `${symbol}|${timeframe.id}`;
    let entry = this.#series.get(key);
    if (force || !entry || (entry.expires <= Date.now() && !entry.loading)) {
      const next = { value: entry?.value ?? null, expires: Date.now() + (SERIES_TTL_MS[timeframe.id] ?? DEFAULT_SERIES_TTL_MS), loading: true };
      next.promise = this.#loadSeries(symbol, timeframe, priority).then(
        (series) => {
          next.value = series;
          next.loading = false;
          return series;
        },
        (error) => {
          next.loading = false;
          if (this.#series.get(key) === next) {
            if (next.value) next.expires = 0; // keep showing the last good data; retry next time
            else this.#series.delete(key);
          }
          throw error;
        },
      );
      next.promise.catch(() => {});
      this.#series.set(key, next);
      this.#trim();
      entry = next;
    }
    return signal ? abortable(entry.promise, signal) : entry.promise;
  }

  /**
   * Cached bars available right now (possibly a little old). Lets pages render instantly.
   * @param {string} symbol
   * @param {string} timeframeId
   * @returns {Series | null} The cached series, or null if none has loaded.
   */
  peekSeries(symbol, timeframeId) {
    return this.#series.get(`${symbol}|${getTimeframe(timeframeId).id}`)?.value ?? null;
  }

  /**
   * Warm the cache for one timeframe (e.g. when the pointer hovers a range button). Low priority,
   * live mode only, and skipped when the cache is fresh or already loading.
   * @param {string} symbol
   * @param {string} timeframeId
   */
  warm(symbol, timeframeId) {
    if (!this.#shouldPrefetch(symbol, timeframeId)) return;
    this.getSeries(symbol, timeframeId, { priority: 'low' }).catch(() => {});
  }

  /**
   * Load likely-next timeframes in the background, one at a time, when the browser is idle.
   * @param {string} symbol
   * @param {string[]} [timeframeIds=PREFETCH_TIMEFRAMES] Timeframes to load, in order.
   */
  prefetch(symbol, timeframeIds = PREFETCH_TIMEFRAMES) {
    if (this.mode !== 'live' || !this.liveAvailable) return;
    const whenIdle = window.requestIdleCallback ?? ((callback) => window.setTimeout(callback, 300));
    whenIdle(async () => {
      for (const id of timeframeIds) {
        if (!this.#shouldPrefetch(symbol, id)) continue;
        try {
          await this.getSeries(symbol, id, { priority: 'low' });
        } catch {
          // prefetching is best-effort
        }
      }
    });
  }

  /**
   * Fetch bars from the source for the current mode. A live 1D load also refreshes the quote cache.
   * @param {string} symbol
   * @param {Timeframe} timeframe
   * @param {'high' | 'low' | 'auto'} [priority]
   * @returns {Promise<Series>}
   */
  async #loadSeries(symbol, timeframe, priority) {
    if (this.mode === 'simulated') return this.simulated.getSeries(symbol, timeframe);
    this.#requireServer();
    const series = await this.live.getSeries(symbol, timeframe, { priority });
    if (timeframe.id === '1D') this.#storeQuote(toQuote({ ...series, spark: series.points }));
    return series;
  }

  /**
   * @param {string} symbol
   * @param {string} timeframeId
   * @returns {boolean} True in live mode when the series isn't cached, loading or fresh.
   */
  #shouldPrefetch(symbol, timeframeId) {
    if (this.mode !== 'live' || !this.liveAvailable) return false;
    const entry = this.#series.get(`${symbol}|${getTimeframe(timeframeId).id}`);
    return !entry || (!entry.loading && entry.expires <= Date.now());
  }

  // ---- quotes ------------------------------------------------------------------------------

  /**
   * Latest quote. Calls made together are sent as one batched request.
   * @param {string} symbol
   * @param {object} [options]
   * @param {number} [options.maxAge=15000] Reuse a cached quote younger than this (milliseconds).
   * @returns {Promise<Quote>} In simulated mode, null if the series is empty.
   * @throws {Error} `code: 'NO_SERVER'` without the Node server; `status` 404 for an unknown symbol.
   */
  async getQuote(symbol, { maxAge = QUOTE_TTL_MS } = {}) {
    if (this.mode === 'simulated') return quoteFromSeries(await this.getSeries(symbol, '1D'));
    const cached = this.#quotes.get(symbol);
    if (cached && Date.now() - cached.fetchedAt < maxAge) return cached.quote;
    this.#requireServer();
    return this.#storeQuote(await this.batcher.load(symbol));
  }

  /**
   * The cached quote, without fetching.
   * @param {string} symbol
   * @returns {Quote | null}
   */
  peekQuote(symbol) {
    return this.#quotes.get(symbol)?.quote ?? null;
  }

  /**
   * Pre-market / after-hours price for a symbol, also stored on the cached quote as `extended`.
   * A newer price from a real-time tick wins over the server's.
   * @param {string} symbol
   * @returns {Promise<import('./seriesUtils.js').ExtendedQuote | null>} Null when unavailable (always in simulated mode).
   */
  async getExtended(symbol) {
    if (this.mode !== 'live' || !this.liveAvailable) return null;
    const fetched = await this.afterHours.get(symbol);
    if (this.mode !== 'live') return null;
    const entry = this.#quotes.get(symbol);
    const existing = entry?.quote.extended ?? null;
    const tickIsNewer = existing && existing.time > (fetched?.time ?? 0) && (fetched || Date.now() - existing.time < EXTENDED_TICK_GRACE_MS);
    const extended = tickIsNewer ? existing : fetched;
    if (entry) entry.quote = { ...entry.quote, extended };
    return extended;
  }

  /**
   * 24/7 stock futures price (weekends, holidays, overnight) for a symbol.
   * @param {string} symbol
   * @returns {Promise<import('./StockFutures.js').FuturesQuote | null>} Null when unavailable, during
   *   the regular session, and always in simulated mode.
   */
  async getFutures(symbol) {
    if (this.mode !== 'live' || !this.liveAvailable) return null;
    const futures = await this.futures.get(symbol);
    return this.mode === 'live' ? futures : null;
  }

  /**
   * Quote loader for the feed's polling fallback; also refreshes the quote cache.
   * @param {string[]} symbols
   * @returns {Promise<Record<string, Quote>>}
   */
  async #pollQuotes(symbols) {
    const { quotes } = await this.live.getQuotes(symbols);
    for (const quote of Object.values(quotes)) this.#storeQuote(quote);
    return quotes;
  }

  /**
   * Cache a quote from the server, keeping newer tick prices and any extended-hours price.
   * @param {Quote} quote
   * @returns {Quote} The quote as stored.
   */
  #storeQuote(quote) {
    const existing = this.#quotes.get(quote.symbol)?.quote;
    // A real-time tick may already be newer than what the server returned: keep its price fields.
    const merged =
      existing?.time && quote.time && existing.time > quote.time
        ? { ...quote, price: existing.price, change: existing.change, changePct: existing.changePct, time: existing.time, extended: existing.extended }
        : { ...quote, extended: existing?.extended ?? null };
    this.#quotes.set(quote.symbol, { quote: merged, fetchedAt: Date.now() });
    return merged;
  }

  // ---- statistics --------------------------------------------------------------------------

  /**
   * Key statistics for a stock page. Uses the 1D bars, plus 3M bars for average volume (or 1Y bars
   * when Yahoo didn't send a 52-week range).
   * @param {string} symbol
   * @returns {Promise<StockStats>}
   * @throws {Error} If the 1D bars can't be loaded; a failure of the longer range only leaves its fields null.
   */
  async getStats(symbol) {
    const day = await this.getSeries(symbol, '1D');
    const today = summarizeSeries(day);
    const quote = this.peekQuote(symbol);
    let high52 = day.fiftyTwoWeekHigh ?? null;
    let low52 = day.fiftyTwoWeekLow ?? null;
    let avgVolume = null;
    try {
      const longer = await this.getSeries(symbol, high52 == null ? '1Y' : '3M');
      const recent = longer.points.slice(-30);
      if (recent.length) avgVolume = recent.reduce((sum, p) => sum + (p.v || 0), 0) / recent.length;
      if (high52 == null) {
        high52 = Math.max(...longer.points.map((p) => p.h));
        low52 = Math.min(...longer.points.map((p) => p.l));
      }
    } catch {
      // the rest of the statistics are still useful
    }
    return {
      open: day.points[0]?.o ?? null,
      high: quote?.dayHigh ?? day.dayHigh ?? today?.high.h ?? null,
      low: quote?.dayLow ?? day.dayLow ?? today?.low.l ?? null,
      previousClose: day.previousClose ?? null,
      volume: quote?.volume ?? day.volume ?? today?.volume ?? null,
      avgVolume,
      high52,
      low52,
      currency: day.currency ?? 'USD',
      source: day.source,
    };
  }

  // ---- real-time updates -------------------------------------------------------------------

  /**
   * Live updates for symbols. Cached series and quotes are already updated when the listener runs.
   * Ticks only flow in live mode.
   * @param {string[]} symbols Ticker symbols (falsy entries and duplicates are ignored).
   * @param {(update: LiveUpdate) => void} listener Called for every tick of a watched symbol.
   * @returns {() => void} Unsubscribe function.
   */
  watch(symbols, listener) {
    const list = [...new Set(symbols.filter(Boolean))];
    for (const symbol of list) {
      if (!this.#watchers.has(symbol)) this.#watchers.set(symbol, new Set());
      this.#watchers.get(symbol).add(listener);
    }
    const unsubscribe = this.mode === 'live' && list.length ? this.feed.subscribe(list) : () => {};
    return () => {
      unsubscribe();
      for (const symbol of list) {
        const set = this.#watchers.get(symbol);
        set?.delete(listener);
        if (set && !set.size) this.#watchers.delete(symbol);
      }
    };
  }

  /**
   * Merge a tick into the caches and notify watchers. Regular-hours ticks update every cached series
   * of the symbol, its sparkline and its quote; extended-hours ticks only set `quote.extended`.
   * @param {Tick} tick
   */
  #onTick(tick) {
    const { symbol } = tick;
    const cached = this.#quotes.get(symbol)?.quote;
    const timeframes = [];
    let quote;

    if (tick.marketHours === 1) {
      this.#lastTickAt.set(symbol, Date.now());
      const lastVolume = this.#dayVolume.get(symbol);
      const volumeDelta =
        Number.isFinite(lastVolume) && Number.isFinite(tick.dayVolume) && tick.dayVolume > lastVolume ? tick.dayVolume - lastVolume : 0;
      if (Number.isFinite(tick.dayVolume)) this.#dayVolume.set(symbol, tick.dayVolume);

      for (const [key, entry] of this.#series) {
        if (entry.value && key.startsWith(`${symbol}|`) && applyTick(entry.value, tick, volumeDelta)) {
          timeframes.push(entry.value.timeframe);
        }
      }
      const previousClose = cached?.previousClose ?? (Number.isFinite(tick.change) ? tick.price - tick.change : null);
      const spark = cached?.spark ?? [];
      if (spark !== this.#series.get(`${symbol}|1D`)?.value?.points) {
        applyTick({ points: spark, interval: '5m', session: cached?.session }, tick); // keep sparklines live too
      }
      quote = {
        ...(cached ?? { symbol, name: symbol, currency: 'USD', source: 'live', session: null }),
        spark,
        price: tick.price,
        previousClose,
        change: Number.isFinite(previousClose) ? tick.price - previousClose : tick.change,
        changePct: previousClose ? ((tick.price - previousClose) / previousClose) * 100 : tick.changePercent,
        dayHigh: pick(Math.max, cached?.dayHigh, tick.dayHigh, tick.price),
        dayLow: pick(Math.min, cached?.dayLow, tick.dayLow, tick.price),
        volume: Number.isFinite(tick.dayVolume) ? tick.dayVolume : cached?.volume,
        time: tick.time,
        extended: null,
      };
    } else {
      if (!cached) return; // extended-hours ticks only decorate a quote we already have
      const base = cached.price;
      quote = {
        ...cached,
        extended: {
          price: tick.price,
          time: tick.time,
          session: tick.marketHours === 0 ? 'pre' : 'post',
          change: tick.price - base,
          changePct: base ? ((tick.price - base) / base) * 100 : 0,
        },
      };
    }

    this.#quotes.set(symbol, { quote, fetchedAt: Date.now() });
    for (const listener of [...(this.#watchers.get(symbol) ?? [])]) {
      try {
        listener({ symbol, quote, tick, timeframes });
      } catch (error) {
        console.error('[market-data] watcher failed', error);
      }
    }
  }

  /**
   * Throws the "start the server" error when live mode can't load data at all.
   * @throws {Error} With `code: 'NO_SERVER'`.
   */
  assertAvailable() {
    if (this.mode === 'live') this.#requireServer();
  }

  // ---- helpers -----------------------------------------------------------------------------

  /** @throws {Error} With `code: 'NO_SERVER'` when the Node server isn't available. */
  #requireServer() {
    if (this.liveAvailable) return;
    throw Object.assign(
      new Error('Real-time prices need the StoinksView server. In the StoinksView folder run "npm start", then reload this page.'),
      { code: 'NO_SERVER', status: 0 },
    );
  }

  /** Drop the oldest cached series beyond {@link MAX_CACHED_SERIES}. */
  #trim() {
    while (this.#series.size > MAX_CACHED_SERIES) this.#series.delete(this.#series.keys().next().value);
  }
}

/**
 * Resolve/reject with `promise`, but reject early if `signal` aborts (without cancelling the shared work).
 * @template T
 * @param {Promise<T>} promise Shared work.
 * @param {AbortSignal} signal This caller's signal.
 * @returns {Promise<T>}
 */
function abortable(promise, signal) {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/**
 * Apply `Math.max`/`Math.min` to the finite values only.
 * @param {(...values: number[]) => number} fn
 * @param {...(number | undefined)} values
 * @returns {number | undefined} Undefined when no value is finite.
 */
function pick(fn, ...values) {
  const finite = values.filter(Number.isFinite);
  return finite.length ? fn(...finite) : undefined;
}
