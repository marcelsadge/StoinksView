import { EventEmitter } from '../../core/EventEmitter.js';
import { decodePricingData, unwrapStreamMessage } from './yahooStreamDecoder.js';

/** @typedef {import('./seriesUtils.js').Quote} Quote */

/**
 * A real-time price update.
 * @typedef {object} Tick
 * @property {string} symbol Ticker symbol.
 * @property {number} price Trade price.
 * @property {number} time Trade time (epoch milliseconds).
 * @property {number} [change] Change from the previous close.
 * @property {number} [changePercent] Change in percent.
 * @property {number} [dayHigh]
 * @property {number} [dayLow]
 * @property {number} [dayVolume] Cumulative shares traded today.
 * @property {number} [previousClose] Only sent by the stream.
 * @property {number} marketHours 0 pre-market, 1 regular, 2 post-market, 3 extended (polled ticks are always 1).
 * @property {'stream' | 'poll'} source Whether the tick came from the WebSocket or the polling fallback.
 */

/** @typedef {'idle' | 'connecting' | 'streaming' | 'polling'} FeedStatus */

const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;
const FAILURES_BEFORE_POLLING = 3;
const POLL_INTERVAL_MS = 5_000;
const STREAM_RETRY_WHILE_POLLING_MS = 120_000;
const IDLE_DISCONNECT_MS = 15_000;

/**
 * Real-time prices pushed from Yahoo Finance's streamer over a WebSocket, straight to the browser.
 * Subscriptions are reference-counted across the app. If the socket keeps failing, the feed falls
 * back to polling batch quotes through the local server, and keeps retrying the socket.
 *
 * Events:
 * - `tick` `(tick: Tick)` for every price update of a subscribed symbol.
 * - `status` `(status: FeedStatus)` when the connection state changes.
 */
export class LivePriceFeed extends EventEmitter {
  /** @type {Map<string, number>} Subscriber count per symbol. */
  #counts = new Map();
  /** @type {WebSocket | null} */
  #ws = null;
  /** @type {FeedStatus} */
  #status = 'idle';
  #failures = 0;
  #reconnectTimer = 0;
  #pollTimer = 0;
  #idleTimer = 0;

  /**
   * @param {object} options
   * @param {string} options.url Streamer WebSocket URL.
   * @param {(symbols: string[]) => Promise<Record<string, Quote>>} options.pollQuotes Loads quotes by
   *   symbol; used when streaming isn't possible.
   */
  constructor({ url, pollQuotes }) {
    super();
    this.url = url;
    this.pollQuotes = pollQuotes;
  }

  /** @returns {FeedStatus} Current connection state. */
  get status() {
    return this.#status;
  }

  /** @returns {string[]} Symbols with at least one subscriber. */
  get symbols() {
    return [...this.#counts.keys()];
  }

  /**
   * Start receiving ticks for `symbols`. Each call adds one reference per symbol; the socket only
   * unsubscribes a symbol when its last subscriber leaves.
   * @param {string[]} symbols Ticker symbols (duplicates are ignored).
   * @returns {() => void} Unsubscribe function (safe to call more than once).
   */
  subscribe(symbols) {
    const list = [...new Set(symbols)];
    const added = [];
    for (const symbol of list) {
      const count = this.#counts.get(symbol) ?? 0;
      this.#counts.set(symbol, count + 1);
      if (count === 0) added.push(symbol);
    }
    window.clearTimeout(this.#idleTimer);
    if (added.length) this.#onAdded(added);

    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const removed = [];
      for (const symbol of list) {
        const count = (this.#counts.get(symbol) ?? 1) - 1;
        if (count <= 0) {
          this.#counts.delete(symbol);
          removed.push(symbol);
        } else {
          this.#counts.set(symbol, count);
        }
      }
      if (removed.length) this.#onRemoved(removed);
    };
  }

  /**
   * Symbols gained their first subscriber: subscribe on the socket (or connect), and poll right
   * away when in fallback mode.
   * @param {string[]} symbols
   */
  #onAdded(symbols) {
    if (this.#status === 'polling') this.#poll();
    if (this.#isOpen()) this.#send({ subscribe: symbols });
    else this.#connect();
  }

  /**
   * Symbols lost their last subscriber: unsubscribe, and schedule a shutdown if nothing is left.
   * @param {string[]} symbols
   */
  #onRemoved(symbols) {
    if (this.#isOpen()) this.#send({ unsubscribe: symbols });
    if (this.#counts.size === 0) {
      // Pages unsubscribe and resubscribe while navigating; only close if nothing comes back.
      this.#idleTimer = window.setTimeout(() => this.#shutdown(), IDLE_DISCONNECT_MS);
    }
  }

  /** @returns {boolean} True when the socket can send. */
  #isOpen() {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

  /** Open the socket (no-op if one is already open or connecting) and resubscribe on open. */
  #connect() {
    if (typeof WebSocket === 'undefined') {
      this.#startPolling();
      return;
    }
    if (this.#ws && (this.#ws.readyState === WebSocket.CONNECTING || this.#ws.readyState === WebSocket.OPEN)) return;
    window.clearTimeout(this.#reconnectTimer);
    if (this.#status !== 'polling') this.#setStatus('connecting');

    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.#handleFailure();
      return;
    }
    this.#ws = ws;
    ws.onopen = () => {
      this.#failures = 0;
      this.#stopPolling();
      this.#setStatus('streaming');
      if (this.#counts.size) this.#send({ subscribe: this.symbols });
    };
    ws.onmessage = (event) => this.#onMessage(event.data);
    ws.onclose = () => {
      if (this.#ws !== ws) return;
      this.#ws = null;
      if (this.#counts.size) this.#handleFailure();
      else this.#setStatus('idle');
    };
    ws.onerror = () => {}; // a close event always follows
  }

  /**
   * Reconnect with exponential backoff; after {@link FAILURES_BEFORE_POLLING} failures, switch to
   * polling and retry the socket only occasionally.
   */
  #handleFailure() {
    this.#failures += 1;
    if (this.#failures >= FAILURES_BEFORE_POLLING) {
      this.#startPolling();
      this.#reconnectTimer = window.setTimeout(() => this.#connect(), STREAM_RETRY_WHILE_POLLING_MS);
      return;
    }
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** (this.#failures - 1));
    this.#setStatus('connecting');
    this.#reconnectTimer = window.setTimeout(() => this.#connect(), delay);
  }

  /**
   * Decode a socket message and emit it as a tick if it's for a subscribed symbol.
   * @param {unknown} data `MessageEvent.data`.
   */
  #onMessage(data) {
    const payload = unwrapStreamMessage(data);
    if (!payload) return;
    let raw;
    try {
      raw = decodePricingData(payload);
    } catch {
      return; // ignore malformed frames
    }
    if (!raw.id || !Number.isFinite(raw.price) || !this.#counts.has(raw.id)) return;
    this.emit('tick', {
      symbol: raw.id,
      price: round(raw.price),
      time: Number.isFinite(raw.time) && raw.time > 0 ? raw.time : Date.now(),
      change: round(raw.change),
      changePercent: raw.changePercent,
      dayHigh: round(raw.dayHigh),
      dayLow: round(raw.dayLow),
      dayVolume: raw.dayVolume,
      previousClose: round(raw.previousClose),
      marketHours: raw.marketHours ?? 1,
      source: 'stream',
    });
  }

  /**
   * Send a JSON control message on the open socket.
   * @param {{ subscribe?: string[], unsubscribe?: string[] }} message
   */
  #send(message) {
    try {
      this.#ws.send(JSON.stringify(message));
    } catch {
      // socket closing; the reconnect path resubscribes everything
    }
  }

  // ---- polling fallback -----------------------------------------------------------------------

  /** Enter fallback mode: poll quotes every {@link POLL_INTERVAL_MS}, starting now. */
  #startPolling() {
    if (this.#status !== 'polling') this.#setStatus('polling');
    if (!this.#pollTimer) {
      this.#pollTimer = window.setInterval(() => this.#poll(), POLL_INTERVAL_MS);
      this.#poll();
    }
  }

  #stopPolling() {
    window.clearInterval(this.#pollTimer);
    this.#pollTimer = 0;
  }

  /** Fetch quotes for every subscribed symbol and emit them as ticks. Skipped while the tab is hidden. */
  async #poll() {
    if (document.hidden || !this.#counts.size) return;
    let quotes;
    try {
      quotes = await this.pollQuotes(this.symbols);
    } catch {
      return;
    }
    for (const quote of Object.values(quotes ?? {})) {
      if (!this.#counts.has(quote.symbol) || !Number.isFinite(quote.price)) continue;
      this.emit('tick', {
        symbol: quote.symbol,
        price: quote.price,
        time: quote.time ?? Date.now(),
        change: quote.change,
        changePercent: quote.changePct,
        dayHigh: quote.dayHigh,
        dayLow: quote.dayLow,
        dayVolume: quote.volume,
        marketHours: 1,
        source: 'poll',
      });
    }
  }

  /** Close the socket and stop all timers, unless someone subscribed again in the meantime. */
  #shutdown() {
    if (this.#counts.size) return;
    window.clearTimeout(this.#reconnectTimer);
    this.#stopPolling();
    const ws = this.#ws;
    this.#ws = null;
    ws?.close();
    this.#failures = 0;
    this.#setStatus('idle');
  }

  /**
   * @param {FeedStatus} status New state; emits `status` only when it changes.
   */
  #setStatus(status) {
    if (status === this.#status) return;
    this.#status = status;
    this.emit('status', status);
  }
}

/**
 * Round to four decimals, removing float32 noise from streamed prices.
 * @param {number | undefined} value
 * @returns {number | undefined} Undefined for a non-finite value.
 */
function round(value) {
  return Number.isFinite(value) ? Math.round(value * 10_000) / 10_000 : undefined;
}
