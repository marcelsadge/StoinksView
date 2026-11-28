/**
 * Tickers served from TradingView instead of Yahoo Finance: US Treasury yields, the US policy
 * interest rate and Bitcoin. The chart and quote routes call into this module for these symbols
 * and get the same response shapes as Yahoo symbols, so the front end treats them like any other
 * ticker.
 *
 * Rates are percentages, so their responses use the pseudo-currency `%` (the front end formats it
 * as a percent instead of dollars); TradingView's free feed has no volume for them. Bitcoin is
 * priced in US dollars and trades around the clock, so its 1D range is the last 24 hours.
 */

import { getTradingViewHistory } from './tradingView.js';
import { UpstreamError } from './yahooFinance.js';

/**
 * App symbol → TradingView symbol. `stepped` series (economic data, published on a schedule) only
 * have a value on each announcement date; they're drawn as a flat line between announcements on
 * the bar times of `TVC:US02Y`, which trades on the same calendar. `currency` defaults to `%`
 * and `type` to `RATE`; `allDay` tickers trade 24/7 (1D = last 24 hours, 1W = last 5 × 24 hours).
 * @type {Record<string, { tv: string, name: string, stepped?: boolean, currency?: string, type?: string, allDay?: boolean }>}
 */
export const TRADINGVIEW_TICKERS = {
  US02Y: { tv: 'TVC:US02Y', name: 'US 2-Year Treasury Yield' },
  US05Y: { tv: 'TVC:US05Y', name: 'US 5-Year Treasury Yield' },
  US10Y: { tv: 'TVC:US10Y', name: 'US 10-Year Treasury Yield' },
  US30Y: { tv: 'TVC:US30Y', name: 'US 30-Year Treasury Yield' },
  USINTR: { tv: 'ECONOMICS:USINTR', name: 'US Interest Rate', stepped: true },
  BTCUSD: { tv: 'COINBASE:BTCUSD', name: 'Bitcoin', currency: 'USD', type: 'CRYPTOCURRENCY', allDay: true },
};

/** Bar times for stepped series. */
const STEP_REFERENCE = 'TVC:US02Y';
const TIMEZONE = 'America/New_York';
const MAX_BARS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Yahoo interval → TradingView resolution. */
const RESOLUTIONS = {
  '1m': '1',
  '2m': '2',
  '5m': '5',
  '15m': '15',
  '30m': '30',
  '60m': '60',
  '90m': '60',
  '1h': '60',
  '1d': 'D',
  '5d': 'D',
  '1wk': 'W',
  '1mo': 'M',
  '3mo': 'M',
};
/** Approximate bar length per resolution, to work out how many bars a range needs. */
const RESOLUTION_MS = { 1: 60e3, 2: 120e3, 5: 300e3, 15: 900e3, 30: 1.8e6, 60: 3.6e6, D: DAY_MS, W: 7 * DAY_MS, M: 28 * DAY_MS };
/** Calendar days to load per Yahoo range (a little extra, so the bar before the range is included). */
const RANGE_DAYS = { '1d': 5, '5d': 10, '1mo': 35, '3mo': 96, '6mo': 187, '1y': 370, '2y': 735, '5y': 1832, '10y': 3658, ytd: 370 };

/**
 * @param {string} symbol Upper-case app symbol.
 * @returns {boolean} True when the symbol is served from TradingView.
 */
export function isTradingViewSymbol(symbol) {
  return Object.hasOwn(TRADINGVIEW_TICKERS, symbol);
}

// ---- cache ------------------------------------------------------------------------------------

/** @type {Map<string, { data: any, fetchedAt: number }>} */
const cache = new Map();
/** @type {Map<string, Promise<any>>} */
const inflight = new Map();

/**
 * Stale-while-revalidate cache with shared in-flight requests (as for Yahoo charts).
 * @template T
 * @param {string} key
 * @param {{ fresh: number, stale: number }} ttl
 * @param {() => Promise<T>} loader
 * @returns {Promise<T>}
 */
function cached(key, { fresh, stale }, loader) {
  const entry = cache.get(key);
  const age = entry ? Date.now() - entry.fetchedAt : Infinity;
  const load = () => {
    if (!inflight.has(key)) {
      inflight.set(
        key,
        loader()
          .then((data) => {
            cache.set(key, { data, fetchedAt: Date.now() });
            return data;
          })
          .finally(() => inflight.delete(key)),
      );
    }
    return inflight.get(key);
  };
  if (age < fresh) return Promise.resolve(entry.data);
  if (age < stale) {
    load().catch(() => {});
    return Promise.resolve(entry.data);
  }
  return load();
}

/**
 * @param {string} range
 * @returns {{ fresh: number, stale: number }}
 */
function ttl(range) {
  if (range === '1d' || range === '5d') return { fresh: 30_000, stale: 5 * 60_000 };
  return { fresh: 5 * 60_000, stale: 60 * 60_000 };
}

// ---- time windows -----------------------------------------------------------------------------

const dateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' });
/** @type {(t: number) => string} New York calendar date, `YYYY-MM-DD`. */
const nyDate = (t) => dateFormatter.format(t);

/**
 * Index of the first bar inside a Yahoo-style range ending at the newest bar.
 * `1d` = the newest trading day, `5d` = the newest five trading days, others are calendar spans.
 * For tickers that trade around the clock, `1d` and `5d` are the last 24 hours and 5 × 24 hours.
 * @param {Array<{ t: number }>} bars Oldest first, non-empty.
 * @param {string} range
 * @param {boolean} [allDay=false] The ticker trades 24/7.
 * @returns {number}
 */
function windowStart(bars, range, allDay = false) {
  if (range === 'max') return 0;
  if (allDay && (range === '1d' || range === '5d')) {
    const start = bars[bars.length - 1].t - (range === '1d' ? 1 : 5) * DAY_MS;
    const i = bars.findIndex((b) => b.t > start);
    return i < 0 ? bars.length - 1 : i;
  }
  if (range === '1d' || range === '5d') {
    const days = [...new Set(bars.map((b) => nyDate(b.t)))];
    const first = days[Math.max(0, days.length - (range === '1d' ? 1 : 5))];
    return bars.findIndex((b) => nyDate(b.t) >= first);
  }
  const end = new Date(bars[bars.length - 1].t);
  let start;
  if (range === 'ytd') start = Date.UTC(end.getUTCFullYear(), 0, 1);
  else {
    const [, count, unit] = /^(\d+)(mo|y)$/.exec(range) ?? [];
    const d = new Date(end);
    if (unit === 'mo') d.setUTCMonth(d.getUTCMonth() - Number(count));
    else d.setUTCFullYear(d.getUTCFullYear() - Number(count));
    start = d.getTime();
  }
  const i = bars.findIndex((b) => b.t >= start);
  return i < 0 ? bars.length - 1 : i;
}

// ---- loading ----------------------------------------------------------------------------------

/**
 * Bars for a TradingView ticker over a Yahoo-style range, including the bar before the range.
 * @param {{ tv: string, stepped?: boolean }} ticker
 * @param {string} range
 * @param {string} interval
 * @returns {Promise<import('./tradingView.js').TvBar[]>}
 */
async function loadBars(ticker, range, interval) {
  const resolution = RESOLUTIONS[interval] ?? 'D';
  const days = RANGE_DAYS[range];
  const bars = days ? Math.min(MAX_BARS, Math.ceil((days * DAY_MS) / RESOLUTION_MS[resolution]) + 20) : MAX_BARS;

  if (!ticker.stepped) {
    const { series, failed } = await getTradingViewHistory([{ symbol: ticker.tv, resolution, bars }]);
    if (!series[ticker.tv]) throw new UpstreamError(failed[ticker.tv] || 'No data from TradingView', 502);
    return series[ticker.tv].bars;
  }

  // Announcements (daily resolution lists each one) held flat on the reference symbol's bar times.
  const { series, failed } = await getTradingViewHistory([
    { symbol: ticker.tv, resolution: 'D', bars: MAX_BARS, key: 'values' },
    { symbol: STEP_REFERENCE, resolution, bars, key: 'times' },
  ]);
  const values = series.values?.bars;
  const times = series.times?.bars;
  if (!values?.length || !times?.length) throw new UpstreamError(failed.values || failed.times || 'No data from TradingView', 502);
  const out = [];
  let j = -1;
  for (const { t } of times) {
    while (j + 1 < values.length && values[j + 1].t <= t) j++;
    if (j < 0) continue;
    const v = values[j].c;
    out.push({ t, o: v, h: v, l: v, c: v, v: 0 });
  }
  return out;
}

/**
 * Bars and quote fields for one TradingView ticker, shaped like a Yahoo chart response.
 * @param {string} symbol App symbol, e.g. `US10Y`.
 * @param {string} range Yahoo range, e.g. `1d`, `5y`.
 * @param {string} interval Yahoo interval, e.g. `5m`, `1wk`.
 * @returns {Promise<import('./yahooFinance.js').ChartResponse>}
 * @throws {UpstreamError} 404 for a symbol this module doesn't serve.
 */
export function getTradingViewChart(symbol, range, interval) {
  const ticker = TRADINGVIEW_TICKERS[symbol];
  if (!ticker) return Promise.reject(new UpstreamError(`No data found for ${symbol}`, 404));
  return cached(`${symbol}|${range}|${interval}`, ttl(range), async () => {
    const all = await loadBars(ticker, range, interval);
    if (!all.length) throw new UpstreamError(`No data found for ${symbol}`, 404);
    const start = windowStart(all, range, ticker.allDay);
    const points = all.slice(start);
    const last = points[points.length - 1];
    const previousClose = start > 0 ? all[start - 1].c : null;
    const change = previousClose === null ? null : last.c - previousClose;
    const today = range === '1d' ? points : null;
    const volume = today ? today.reduce((sum, p) => sum + (p.v || 0), 0) : 0;
    return {
      symbol,
      name: ticker.name,
      currency: ticker.currency ?? '%',
      exchange: ticker.tv.split(':')[0],
      instrumentType: ticker.type ?? 'RATE',
      timezone: TIMEZONE,
      price: last.c,
      previousClose,
      change,
      changePercent: change !== null && previousClose ? (change / previousClose) * 100 : null,
      dayHigh: today ? Math.max(...today.map((p) => p.h)) : null,
      dayLow: today ? Math.min(...today.map((p) => p.l)) : null,
      volume: volume || null,
      marketTime: last.t,
      fiftyTwoWeekHigh: null,
      fiftyTwoWeekLow: null,
      session: null,
      points,
    };
  });
}

/**
 * Quotes and sparklines for TradingView tickers, shaped like `getQuotes` results from Yahoo.
 * @param {string[]} symbols App symbols this module serves.
 * @param {string} range Sparkline range.
 * @param {string} interval Sparkline interval.
 * @returns {Promise<import('./yahooFinance.js').QuotesResult>}
 */
export async function getTradingViewQuotes(symbols, range, interval) {
  const quotes = {};
  const failed = {};
  await Promise.all(
    symbols.map(async (symbol) => {
      try {
        const { points, ...fields } = await getTradingViewChart(symbol, range, interval);
        quotes[symbol] = { ...fields, spark: points.map((p) => ({ t: p.t, c: p.c })) };
      } catch (error) {
        failed[symbol] = error.message;
      }
    }),
  );
  return { quotes, missing: [], failed };
}
