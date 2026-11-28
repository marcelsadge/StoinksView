/**
 * Pre-market and after-hours prices from Yahoo Finance.
 *
 * Yahoo has no per-stock futures, but its chart endpoint returns extended-hours trades when asked
 * with `includePrePost=true` (pre-market 4:00–9:30 ET, after hours 16:00–20:00 ET for US stocks).
 * The newest 1-minute bar tells us which session traded last:
 *   after the regular close   → after-hours price (also shown overnight and on weekends)
 *   before the regular open   → pre-market price
 *   inside the regular session, or no extended trades → nothing (null)
 */
import { UpstreamError, cached, fetchJson } from './yahooFinance.js';

/**
 * Body of `GET /api/market/extended/:symbol` when a price is available.
 * @typedef {object} ExtendedHoursQuote
 * @property {string} symbol
 * @property {'pre' | 'post'} session Which extended session the price is from.
 * @property {number} price Last extended-hours trade.
 * @property {number} time When it traded (epoch milliseconds).
 * @property {number} change Versus the latest regular-session price.
 * @property {number} changePct Change in percent.
 */

const TTL = { fresh: 15_000, stale: 60_000 };

/**
 * The latest pre-market or after-hours price for a symbol.
 * @param {string} symbol Upper-case ticker.
 * @returns {Promise<ExtendedHoursQuote | null>} Null when there is no extended-hours price right now.
 * @throws {UpstreamError} 404 for an unknown symbol.
 */
export function getExtendedHours(symbol) {
  return cached(`extended|${symbol}`, TTL, async () => {
    const body = await fetchJson(`/v8/finance/chart/${encodeURIComponent(symbol)}?range=1d&interval=1m&includePrePost=true`);
    const result = body?.chart?.result?.[0];
    if (!result) throw new UpstreamError(body?.chart?.error?.description || `No data found for ${symbol}`, 404);
    return extendedFromChart(result, symbol);
  });
}

/**
 * Pick the extended-hours price out of a Yahoo chart result fetched with `includePrePost=true`.
 * @param {Record<string, any>} result `chart.result[0]`.
 * @param {string} symbol Requested symbol.
 * @returns {ExtendedHoursQuote | null}
 */
export function extendedFromChart(result, symbol) {
  const meta = result.meta ?? {};
  if (!meta.hasPrePostMarketData) return null; // crypto, indices, most non-US listings
  const base = meta.regularMarketPrice;
  if (!Number.isFinite(base) || base <= 0) return null;

  // tradingPeriods describes the day of the returned bars; currentTradingPeriod may already be the next day.
  const periods = {
    pre: meta.tradingPeriods?.pre?.[0]?.[0] ?? meta.currentTradingPeriod?.pre,
    regular: meta.tradingPeriods?.regular?.[0]?.[0] ?? meta.currentTradingPeriod?.regular,
    post: meta.tradingPeriods?.post?.[0]?.[0] ?? meta.currentTradingPeriod?.post,
  };
  if (!periods.regular?.start || !periods.regular?.end) return null;

  const last = lastTrade(result);
  if (!last) return null;
  let session = null;
  if (last.t >= periods.regular.end && (!periods.post?.end || last.t <= periods.post.end)) session = 'post';
  else if (last.t < periods.regular.start && (!periods.pre?.start || last.t >= periods.pre.start)) session = 'pre';
  if (!session) return null;

  const change = last.c - base;
  return {
    symbol: meta.symbol || symbol,
    session,
    price: last.c,
    time: last.t * 1000,
    change,
    changePct: (change / base) * 100,
  };
}

/**
 * Newest bar with a close.
 * @param {Record<string, any>} result
 * @returns {{ t: number, c: number } | null} Time in epoch seconds.
 */
function lastTrade(result) {
  const timestamps = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  for (let i = timestamps.length - 1; i >= 0; i--) {
    if (Number.isFinite(closes[i])) return { t: timestamps[i], c: closes[i] };
  }
  return null;
}
