import { EventEmitter } from '../../core/EventEmitter.js';
import { PREFETCH_TIMEFRAMES, PRICE_STREAM_URL, getTimeframe } from '../../config.js';
import { LiveDataSource, toQuote } from './LiveDataSource.js';
import { SimulatedDataSource } from './SimulatedDataSource.js';
import { LivePriceFeed } from './LivePriceFeed.js';
import { QuoteBatcher } from './QuoteBatcher.js';
import { applyTick, quoteFromSeries, summarizeSeries } from './seriesUtils.js';

const SERIES_TTL_MS = { '1D': 30_000, '1W': 120_000, '1M': 300_000 };
const DEFAULT_SERIES_TTL_MS = 600_000;
const QUOTE_TTL_MS = 15_000;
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
 * Events: 'mode' (mode), 'stream-status' (status)
 */
export class MarketDataService extends EventEmitter {
  #series = new Map(); // `${symbol}|${timeframe}` → { promise, value, expires }
  #quotes = new Map(); // symbol → { quote, fetchedAt }
  #watchers = new Map(); // symbol → Set<listener>
  #dayVolume = new Map(); // symbol → last cumulative volume seen in a tick
  #lastTickAt = new Map();

  constructor({ mode = 'live', serverCaps = {} } = {}) {
    super();
    this.mode = mode;
    this.serverCaps = serverCaps;
    this.live = new LiveDataSource();
    this.simulated = new SimulatedDataSource();
    this.batcher = new QuoteBatcher((symbols) => this.live.getQuotes(symbols));
    this.feed = new LivePriceFeed({ url: PRICE_STREAM_URL, pollQuotes: (symbols) => this.#pollQuotes(symbols) });
    this.feed.on('tick', (tick) => this.#onTick(tick));
    this.feed.on('status', (status) => this.emit('stream-status', status));
  }

  /** True when the Node server (bars + quotes proxy) is reachable. */
  get liveAvailable() {
    return Boolean(this.serverCaps.market);
  }

  get streamStatus() {
    return this.mode === 'live' ? this.feed.status : 'off';
  }

  /** Time of the last real-time tick for a symbol (0 if none yet). */
  lastTickAt(symbol) {
    return this.#lastTickAt.get(symbol) ?? 0;
  }

  setMode(mode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.#series.clear();
    this.#quotes.clear();
    this.emit('mode', mode);
  }

  // ---- bars --------------------------------------------------------------------------------

  /** Bars for a symbol/timeframe. Concurrent callers share one request; `signal` cancels only this caller. */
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

  /** Cached bars available right now (possibly a little old), or null. Lets pages render instantly. */
  peekSeries(symbol, timeframeId) {
    return this.#series.get(`${symbol}|${getTimeframe(timeframeId).id}`)?.value ?? null;
  }

  /** Warm the cache for one timeframe (e.g. when the pointer hovers a range button). */
  warm(symbol, timeframeId) {
    if (!this.#shouldPrefetch(symbol, timeframeId)) return;
    this.getSeries(symbol, timeframeId, { priority: 'low' }).catch(() => {});
  }

  /** Load likely-next timeframes in the background, one at a time, when the browser is idle. */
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

  async #loadSeries(symbol, timeframe, priority) {
    if (this.mode === 'simulated') return this.simulated.getSeries(symbol, timeframe);
    this.#requireServer();
    const series = await this.live.getSeries(symbol, timeframe, { priority });
    if (timeframe.id === '1D') this.#storeQuote(toQuote({ ...series, spark: series.points }));
    return series;
  }

  #shouldPrefetch(symbol, timeframeId) {
    if (this.mode !== 'live' || !this.liveAvailable) return false;
    const entry = this.#series.get(`${symbol}|${getTimeframe(timeframeId).id}`);
    return !entry || (!entry.loading && entry.expires <= Date.now());
  }

  // ---- quotes ------------------------------------------------------------------------------

  /** Latest quote. Calls made together are sent as one batched request. */
  async getQuote(symbol, { maxAge = QUOTE_TTL_MS } = {}) {
    if (this.mode === 'simulated') return quoteFromSeries(await this.getSeries(symbol, '1D'));
    const cached = this.#quotes.get(symbol);
    if (cached && Date.now() - cached.fetchedAt < maxAge) return cached.quote;
    this.#requireServer();
    return this.#storeQuote(await this.batcher.load(symbol));
  }

  peekQuote(symbol) {
    return this.#quotes.get(symbol)?.quote ?? null;
  }

  async #pollQuotes(symbols) {
    const { quotes } = await this.live.getQuotes(symbols);
    for (const quote of Object.values(quotes)) this.#storeQuote(quote);
    return quotes;
  }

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
   * Live updates for symbols: listener({ symbol, quote, tick, timeframes }) where `timeframes` lists
   * the cached series (by timeframe id) that the tick changed. Returns an unsubscribe function.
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

  /** Throws the "start the server" error when live mode can't load data at all. */
  assertAvailable() {
    if (this.mode === 'live') this.#requireServer();
  }

  // ---- helpers -----------------------------------------------------------------------------

  #requireServer() {
    if (this.liveAvailable) return;
    throw Object.assign(
      new Error('Real-time prices need the StoinksView server. In the StoinksView folder run "npm start", then reload this page.'),
      { code: 'NO_SERVER', status: 0 },
    );
  }

  #trim() {
    while (this.#series.size > MAX_CACHED_SERIES) this.#series.delete(this.#series.keys().next().value);
  }
}

/** Resolve/reject with `promise`, but reject early if `signal` aborts (without cancelling the shared work). */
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

function pick(fn, ...values) {
  const finite = values.filter(Number.isFinite);
  return finite.length ? fn(...finite) : undefined;
}
