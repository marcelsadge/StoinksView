/**
 * Minimal TradingView chart-data client. TradingView has no public API: this speaks the same
 * websocket protocol its web charts use, as an anonymous (logged-out) visitor. It's unofficial and
 * may stop working if TradingView changes the protocol. Used for the ECONOMICS:* macro series
 * (money supply), which Yahoo Finance doesn't carry.
 *
 * Protocol: every message is framed as `~m~<length>~m~<payload>`. Payloads are JSON `{ m, p }`
 * commands, or `~h~<n>` heartbeats that must be echoed back to keep the connection open.
 */

import { UpstreamError } from './yahooFinance.js';

const SOCKET_URL = 'wss://data.tradingview.com/socket.io/websocket?type=chart';
const ORIGIN = 'https://www.tradingview.com';
const TIMEOUT_MS = 25_000;

/**
 * One bar from TradingView. Economic series repeat the same value in open/high/low/close.
 * @typedef {object} TvBar
 * @property {number} t Bar start, epoch milliseconds.
 * @property {number} o
 * @property {number} h
 * @property {number} l
 * @property {number} c Close (the series value).
 * @property {number} v Volume (0 when TradingView sends none).
 */

/**
 * History of one symbol.
 * @typedef {object} TvSeries
 * @property {string} symbol Full TradingView symbol, e.g. `ECONOMICS:USM2`.
 * @property {string} currency ISO code of the values, e.g. `USD` (may be empty, e.g. for yields).
 * @property {string} description e.g. "United States Money Supply M2".
 * @property {string} exchange e.g. `TVC`, `ECONOMICS`.
 * @property {string} timezone IANA zone of the symbol's sessions.
 * @property {TvBar[]} bars Oldest first.
 */

/**
 * @param {string} payload
 * @returns {string} The payload in TradingView's `~m~<length>~m~` framing.
 */
function frame(payload) {
  return `~m~${payload.length}~m~${payload}`;
}

/**
 * Split a socket message into its framed payloads.
 * @param {string} data
 * @returns {string[]}
 */
function unframe(data) {
  const out = [];
  let pos = 0;
  while (pos < data.length) {
    const match = /^~m~(\d+)~m~/.exec(data.slice(pos));
    if (!match) break;
    const start = pos + match[0].length;
    const length = Number(match[1]);
    out.push(data.slice(start, start + length));
    pos = start + length;
  }
  return out;
}

/**
 * One history request. A plain string is a symbol with the call's default resolution and length.
 * @typedef {string | { symbol: string, resolution?: string, bars?: number, key?: string }} TvRequest
 *   `key` names the result (defaults to the symbol), so one symbol can be loaded at two resolutions.
 */

/**
 * Load the history of several symbols over one websocket connection (one chart session each).
 * Symbols that TradingView can't resolve are reported in `failed` instead of failing the call.
 * @param {TvRequest[]} requests Full TradingView symbols, e.g. `ECONOMICS:USM2`, or per-symbol requests.
 * @param {object} [options] Defaults for requests that don't set their own.
 * @param {string} [options.resolution='1M'] Bar size: `5`, `60` (minutes), `D`, `W`, `M`…
 * @param {number} [options.bars=600] How many bars back to request.
 * @returns {Promise<{ series: Record<string, TvSeries>, failed: Record<string, string> }>} Keyed by request key.
 * @throws {UpstreamError} If the connection fails or nothing loads before the timeout.
 */
export function getTradingViewHistory(requests, { resolution = '1M', bars = 600 } = {}) {
  if (typeof WebSocket !== 'function') {
    return Promise.reject(new UpstreamError('TradingView data needs Node 22 or newer (built-in WebSocket).', 502));
  }
  return new Promise((resolve, reject) => {
    /** @type {Record<string, TvSeries>} */
    const series = {};
    /** @type {Record<string, string>} */
    const failed = {};
    const sessions = new Map(
      requests.map((request, i) => {
        const r = typeof request === 'string' ? { symbol: request } : request;
        return [
          `cs_${i}`,
          {
            symbol: r.symbol,
            key: r.key ?? r.symbol,
            resolution: r.resolution ?? resolution,
            count: r.bars ?? bars,
            currency: '',
            description: '',
            exchange: '',
            timezone: '',
            bars: new Map(),
          },
        ];
      }),
    );
    const pending = new Set(sessions.keys());
    let settled = false;

    const ws = new WebSocket(SOCKET_URL, { headers: { Origin: ORIGIN } });
    const send = (m, p) => ws.send(frame(JSON.stringify({ m, p })));

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        // already closed
      }
      for (const [id, session] of sessions) {
        if (session.bars.size) {
          series[session.key] = {
            symbol: session.symbol,
            currency: session.currency,
            description: session.description,
            exchange: session.exchange,
            timezone: session.timezone,
            bars: [...session.bars.values()].sort((a, b) => a.t - b.t),
          };
        } else if (!failed[session.key]) {
          failed[session.key] = pending.has(id) ? 'Timed out' : 'No data';
        }
      }
      if (!Object.keys(series).length) reject(new UpstreamError('TradingView returned no data.', 502));
      else resolve({ series, failed });
    };
    const done = (id) => {
      pending.delete(id);
      if (!pending.size) finish();
    };
    const timer = setTimeout(finish, TIMEOUT_MS);

    ws.onopen = () => {
      send('set_auth_token', ['unauthorized_user_token']);
      for (const [id, { symbol, resolution: res, count }] of sessions) {
        send('chart_create_session', [id, '']);
        send('resolve_symbol', [id, 'sym', `=${JSON.stringify({ symbol, adjustment: 'splits' })}`]);
        send('create_series', [id, 's', 's', 'sym', res, count, '']);
      }
    };

    ws.onmessage = (event) => {
      for (const payload of unframe(String(event.data))) {
        if (payload.startsWith('~h~')) {
          ws.send(frame(payload)); // heartbeat
          continue;
        }
        let msg;
        try {
          msg = JSON.parse(payload);
        } catch {
          continue;
        }
        const id = msg.p?.[0];
        const session = sessions.get(id);
        if (!session) continue;
        switch (msg.m) {
          case 'symbol_resolved':
            session.currency = msg.p[2]?.currency_code ?? '';
            session.description = msg.p[2]?.description ?? '';
            session.exchange = msg.p[2]?.exchange ?? '';
            session.timezone = msg.p[2]?.timezone ?? '';
            break;
          case 'timescale_update':
          case 'du':
            for (const bar of msg.p[1]?.s?.s ?? []) {
              const [time, open, high, low, close, volume] = bar.v;
              if (!Number.isFinite(time) || !Number.isFinite(close)) continue;
              const o = Number.isFinite(open) ? open : close;
              session.bars.set(time, {
                t: time * 1000,
                o,
                h: Math.max(Number.isFinite(high) ? high : close, o, close),
                l: Math.min(Number.isFinite(low) ? low : close, o, close),
                c: close,
                v: Number.isFinite(volume) ? volume : 0,
              });
            }
            break;
          case 'series_completed':
            done(id);
            break;
          case 'symbol_error':
          case 'series_error':
            failed[session.key] = String(msg.p[2] ?? msg.m);
            done(id);
            break;
          case 'critical_error':
            failed[session.key] = 'TradingView error';
            done(id);
            break;
          default:
            break;
        }
      }
    };

    ws.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new UpstreamError("Couldn't connect to TradingView.", 502));
    };
    ws.onclose = () => finish();
  });
}
