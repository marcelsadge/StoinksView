/**
 * Global M2: the money supply of the largest economies, each converted to US dollars and added up.
 * Money supply comes from TradingView's ECONOMICS series (monthly, in local currency); exchange
 * rates are Yahoo Finance daily closes (`EURUSD=X`, …).
 *
 * The total is daily, like TradingView's own Global M2 scripts on a daily chart: each country's
 * monthly figure holds for the whole month and is converted at each day's exchange rate, so
 * currency moves show up day to day. Countries report on different schedules, so each one's latest
 * figure is carried forward until it publishes the next one. The series starts on the first day
 * every country (and its exchange rate) has data.
 */

import { getTradingViewHistory } from './tradingView.js';
import { getChart } from './yahooFinance.js';

/**
 * The economies summed (Australia publishes M3 rather than M2). TradingView names the UK `GBM2`.
 * @type {Array<{ symbol: string, name: string }>}
 */
export const GLOBAL_M2_COMPONENTS = [
  { symbol: 'ECONOMICS:USM2', name: 'United States' },
  { symbol: 'ECONOMICS:EUM2', name: 'Eurozone' },
  { symbol: 'ECONOMICS:CNM2', name: 'China' },
  { symbol: 'ECONOMICS:JPM2', name: 'Japan' },
  { symbol: 'ECONOMICS:GBM2', name: 'United Kingdom' },
  { symbol: 'ECONOMICS:CAM2', name: 'Canada' },
  { symbol: 'ECONOMICS:AUM3', name: 'Australia' },
  { symbol: 'ECONOMICS:INM2', name: 'India' },
  { symbol: 'ECONOMICS:KRM2', name: 'South Korea' },
  { symbol: 'ECONOMICS:BRM2', name: 'Brazil' },
  { symbol: 'ECONOMICS:RUM2', name: 'Russia' },
  { symbol: 'ECONOMICS:CHM2', name: 'Switzerland' },
  { symbol: 'ECONOMICS:MXM2', name: 'Mexico' },
  { symbol: 'ECONOMICS:IDM2', name: 'Indonesia' },
  { symbol: 'ECONOMICS:TRM2', name: 'Turkey' },
  { symbol: 'ECONOMICS:SAM2', name: 'Saudi Arabia' },
  { symbol: 'ECONOMICS:ARM2', name: 'Argentina' },
  { symbol: 'ECONOMICS:ZAM2', name: 'South Africa' },
];

/** Exchange rates move daily: refresh hourly, but serve a stale result for up to 3 days if needed. */
const FRESH_MS = 60 * 60 * 1000;
const STALE_MS = 3 * 24 * 60 * 60 * 1000;
/** Yahoo returns monthly bars for `range=max`, so ask for a fixed span of daily bars. */
const FX_RANGE = '25y';
/** A one-day exchange-rate move this large that reverses the next day is treated as a bad print. */
const FX_SPIKE = 0.03;

/**
 * One country's contribution on the latest day.
 * @typedef {object} GlobalM2Component
 * @property {string} symbol
 * @property {string} name
 * @property {string} currency
 * @property {string} lastReported Month of the latest figure, `YYYY-MM`.
 * @property {number} usd Contribution to the latest total, in US dollars.
 */

/**
 * Body of `GET /api/macro/global-m2`.
 * @typedef {object} GlobalM2Result
 * @property {Array<{ t: number, v: number }>} points Daily totals in US dollars; `t` is the day's start (UTC ms).
 * @property {GlobalM2Component[]} components
 * @property {Record<string, string>} missing Symbols left out of the total, with the reason.
 * @property {number} updatedAt When this was computed (epoch ms).
 */

/** @type {{ data: GlobalM2Result, fetchedAt: number } | null} */
let cache = null;
/** @type {Promise<GlobalM2Result> | null} */
let inflight = null;

/**
 * Global M2 history, cached for an hour and refreshed in the background once stale.
 * @returns {Promise<GlobalM2Result>}
 */
export function getGlobalM2() {
  const age = cache ? Date.now() - cache.fetchedAt : Infinity;
  if (age < FRESH_MS) return Promise.resolve(cache.data);
  const refresh = () => {
    inflight ??= computeGlobalM2()
      .then((data) => {
        cache = { data, fetchedAt: Date.now() };
        return data;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };
  if (age < STALE_MS) {
    refresh().catch(() => {});
    return Promise.resolve(cache.data);
  }
  return refresh();
}

/**
 * UTC day key, e.g. `2026-10-31`. Shifted by a few hours so bars stamped late in the evening UTC
 * (midnight London time) count for the next day.
 * @type {(t: number) => string}
 */
const dayKey = (t) => new Date(t + 6 * 60 * 60 * 1000).toISOString().slice(0, 10);

/**
 * Lookup over sorted string keys (days or months) where each key carries the latest value at or
 * before it.
 * @param {Map<string, number>} byKey
 * @returns {{ first: string, last: string, at: (key: string) => number | null }}
 */
function stepLookup(byKey) {
  const keys = [...byKey.keys()].sort();
  return {
    first: keys[0],
    last: keys[keys.length - 1],
    at(key) {
      let lo = 0;
      let hi = keys.length - 1;
      let found = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (keys[mid] <= key) {
          found = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      return found < 0 ? null : byKey.get(keys[found]);
    },
  };
}

/**
 * Money supply by month (`YYYY-MM`). Each monthly figure applies from the 1st of its month.
 * @param {Array<{ t: number, c: number }>} bars Oldest first.
 */
function monthlySupply(bars) {
  const byMonth = new Map();
  for (const bar of bars) if (Number.isFinite(bar.c) && bar.c > 0) byMonth.set(new Date(bar.t).toISOString().slice(0, 7), bar.c);
  return stepLookup(byMonth);
}

/**
 * Exchange rate by day (`YYYY-MM-DD`), skipping one-day spikes that reverse the next day.
 * @param {Array<{ t: number, c: number }>} bars Oldest first.
 */
function dailyRates(bars) {
  const valid = bars.filter((b) => Number.isFinite(b.c) && b.c > 0);
  const byDay = new Map();
  valid.forEach((bar, i) => {
    const prev = valid[i - 1]?.c;
    const next = valid[i + 1]?.c;
    if (prev && next) {
      const up = bar.c / prev - 1;
      const back = bar.c / next - 1;
      if (Math.abs(up) > FX_SPIKE && Math.abs(back) > FX_SPIKE && Math.sign(up) === Math.sign(back)) return;
    }
    byDay.set(dayKey(bar.t), bar.c);
  });
  return stepLookup(byDay);
}

/**
 * Fetch every country's money supply and exchange rate and add them up per day.
 * @returns {Promise<GlobalM2Result>}
 */
async function computeGlobalM2() {
  const { series, failed } = await getTradingViewHistory(GLOBAL_M2_COMPONENTS.map((c) => c.symbol));
  const missing = { ...failed };

  const currencies = [...new Set(Object.values(series).map((s) => s.currency).filter((c) => c && c !== 'USD'))];
  const fxResults = await Promise.allSettled(currencies.map((ccy) => getChart(`${ccy}USD=X`, FX_RANGE, '1d')));
  /** @type {Map<string, ReturnType<typeof stepLookup>>} */
  const fx = new Map([['USD', stepLookup(new Map([['0000-00-00', 1]]))]]);
  /** Trading days of any currency: the days the total is computed for. */
  const days = new Set();
  currencies.forEach((ccy, i) => {
    const result = fxResults[i];
    if (result.status !== 'fulfilled' || !result.value.points.length) return;
    fx.set(ccy, dailyRates(result.value.points));
    for (const bar of result.value.points) days.add(dayKey(bar.t));
  });

  const parts = [];
  for (const component of GLOBAL_M2_COMPONENTS) {
    const s = series[component.symbol];
    if (!s) continue;
    const rate = fx.get(s.currency);
    if (!rate) {
      missing[component.symbol] = `No ${s.currency}/USD exchange rate`;
      continue;
    }
    parts.push({ ...component, currency: s.currency, supply: monthlySupply(s.bars), rate });
  }
  if (!parts.length) throw new Error('No money supply data available.');

  // Start on the first day every country and exchange rate has data.
  const start = parts.reduce((m, p) => [m, `${p.supply.first}-01`, p.rate.first].sort().at(-1), '0000-00-00');
  const sortedDays = [...days].filter((d) => d >= start).sort();
  if (!sortedDays.length) throw new Error('No exchange rate data available.');

  const total = (day) => parts.reduce((sum, p) => sum + p.supply.at(day.slice(0, 7)) * p.rate.at(day), 0);
  const points = sortedDays.map((day) => ({ t: Date.parse(`${day}T00:00:00Z`), v: total(day) }));

  const lastDay = sortedDays[sortedDays.length - 1];
  const components = parts.map((p) => ({
    symbol: p.symbol,
    name: p.name,
    currency: p.currency,
    lastReported: p.supply.last,
    usd: p.supply.at(lastDay.slice(0, 7)) * p.rate.at(lastDay),
  }));
  if (Object.keys(missing).length) console.warn('[global-m2] Left out of the total:', missing);
  return { points, components, missing, updatedAt: Date.now() };
}
