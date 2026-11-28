import { EventEmitter } from '../../core/EventEmitter.js';
import { decodePricingData, unwrapStreamMessage } from './yahooStreamDecoder.js';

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
 * Events: 'tick' → { symbol, price, time, change, changePercent, dayHigh, dayLow, dayVolume, marketHours, source }
 *         'status' → 'idle' | 'connecting' | 'streaming' | 'polling'
 */
export class LivePriceFeed extends EventEmitter {
  #counts = new Map();
  #ws = null;
  #status = 'idle';
  #failures = 0;
  #reconnectTimer = 0;
  #pollTimer = 0;
  #idleTimer = 0;

  /** pollQuotes(symbols) → Promise<{ [symbol]: quote }> is used when streaming isn't possible. */
  constructor({ url, pollQuotes }) {
    super();
    this.url = url;
    this.pollQuotes = pollQuotes;
  }

  get status() {
    return this.#status;
  }

  get symbols() {
    return [...this.#counts.keys()];
  }

  /** Start receiving ticks for `symbols`. Returns an unsubscribe function. */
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

  #onAdded(symbols) {
    if (this.#status === 'polling') this.#poll();
    if (this.#isOpen()) this.#send({ subscribe: symbols });
    else this.#connect();
  }

  #onRemoved(symbols) {
    if (this.#isOpen()) this.#send({ unsubscribe: symbols });
    if (this.#counts.size === 0) {
      // Pages unsubscribe and resubscribe while navigating; only close if nothing comes back.
      this.#idleTimer = window.setTimeout(() => this.#shutdown(), IDLE_DISCONNECT_MS);
    }
  }

  #isOpen() {
    return this.#ws?.readyState === WebSocket.OPEN;
  }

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

  #send(message) {
    try {
      this.#ws.send(JSON.stringify(message));
    } catch {
      // socket closing; the reconnect path resubscribes everything
    }
  }

  // ---- polling fallback -----------------------------------------------------------------------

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

  #setStatus(status) {
    if (status === this.#status) return;
    this.#status = status;
    this.emit('status', status);
  }
}

function round(value) {
  return Number.isFinite(value) ? Math.round(value * 10_000) / 10_000 : undefined;
}
