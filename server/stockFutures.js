/**
 * 24/7 stock futures prices from Hyperliquid's public, keyless info API (https://api.hyperliquid.xyz/info).
 *
 * US single-stock futures no longer exist on regulated exchanges, but Hyperliquid's builder-deployed
 * perp exchanges (trade.xyz, Felix, Kinetiq, …) list perpetual futures on US stocks that trade around
 * the clock, including weekends. Their price is the market's view of the stock while Nasdaq/NYSE are
 * closed, independent of the pre-market / after-hours prints.
 *
 * Lookup for a ticker such as AAPL:
 *   1. perpCategories  → every `<dex>:AAPL` market tagged "stocks" (commodities like xyz:CL are skipped)
 *   2. metaAndAssetCtxs per candidate dex → mark price, order book mid, 24h volume
 *   3. pick the most liquid live market; drop it if its price is far from the stock's (a name clash)
 * Returns null during the regular session (the futures just track the stock then) and whenever no
 * usable market exists.
 */
import { UpstreamError, cached, getQuotes } from './yahooFinance.js';

/**
 * Body of `GET /api/market/futures/:symbol` when a price is available.
 * @typedef {object} StockFuturesQuote
 * @property {string} symbol Stock ticker.
 * @property {string} market Hyperliquid market id, e.g. `xyz:AAPL`.
 * @property {string} venue Exchange display name, e.g. `XYZ`.
 * @property {number} price Mark price.
 * @property {number} time When the price was fetched (epoch milliseconds).
 * @property {number} change Versus the stock's latest regular-session price.
 * @property {number} changePct Change in percent.
 * @property {number} volume24h Notional volume over the last 24 hours (USD).
 */

const INFO_URL = 'https://api.hyperliquid.xyz/info';
const TIMEOUT_MS = 8_000;
/** A futures price further than this from the stock's price is assumed to be a different asset. */
const MAX_DEVIATION = 0.25;
const META_TTL = { fresh: 10 * 60_000, stale: 60 * 60_000 };
const CTX_TTL = { fresh: 10_000, stale: 60_000 };

/**
 * POST a request to the Hyperliquid info API.
 * @param {Record<string, any>} body
 * @returns {Promise<any>}
 * @throws {UpstreamError}
 */
async function info(body) {
  let response;
  try {
    response = await fetch(INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error.name === 'TimeoutError') throw new UpstreamError('Hyperliquid did not respond in time', 504);
    throw new UpstreamError(`Could not reach Hyperliquid (${error.cause?.code || error.message})`, 502);
  }
  if (!response.ok) throw new UpstreamError(`Hyperliquid responded with HTTP ${response.status}`, response.status === 429 ? 429 : 502);
  return response.json();
}

/** @returns {Promise<Map<string, string[]>>} Upper-case ticker → dexes that list it as a stock. */
function stockMarkets() {
  return cached('hl|categories', META_TTL, async () => {
    const byTicker = new Map();
    for (const [name, category] of (await info({ type: 'perpCategories' })) ?? []) {
      if (typeof name !== 'string' || !/^stocks?$/i.test(String(category))) continue;
      const [dex, ticker] = name.split(':');
      if (!dex || !ticker) continue; // the main (crypto) exchange has no prefix
      const key = ticker.toUpperCase();
      if (!byTicker.has(key)) byTicker.set(key, []);
      byTicker.get(key).push(dex);
    }
    return byTicker;
  });
}

/** @returns {Promise<Map<string, string>>} Dex id → display name. */
function dexNames() {
  return cached('hl|dexs', META_TTL, async () => {
    const names = new Map();
    for (const dex of (await info({ type: 'perpDexs' })) ?? []) {
      if (dex?.name) names.set(dex.name, dex.fullName || dex.name);
    }
    return names;
  });
}

/**
 * Live state of every market on one dex.
 * @param {string} dex
 * @returns {Promise<Map<string, { mark: number, mid: number | null, volume: number, delisted: boolean }>>} By market id.
 */
function dexContexts(dex) {
  return cached(`hl|ctx|${dex}`, CTX_TTL, async () => {
    const [meta, contexts] = (await info({ type: 'metaAndAssetCtxs', dex })) ?? [];
    const markets = new Map();
    (meta?.universe ?? []).forEach((asset, i) => {
      const ctx = contexts?.[i];
      if (!asset?.name || !ctx) return;
      markets.set(asset.name, {
        mark: Number(ctx.markPx),
        mid: ctx.midPx == null ? null : Number(ctx.midPx),
        volume: Number(ctx.dayNtlVlm) || 0,
        delisted: Boolean(asset.isDelisted),
      });
    });
    return markets;
  });
}

/**
 * The most liquid live stock-perp market for a ticker.
 * @param {string} symbol Upper-case ticker.
 * @returns {Promise<{ market: string, dex: string, price: number, volume: number } | null>}
 */
async function bestMarket(symbol) {
  const dexes = (await stockMarkets()).get(symbol) ?? [];
  const found = await Promise.all(
    dexes.map(async (dex) => {
      const market = `${dex}:${symbol}`;
      const ctx = (await dexContexts(dex).catch(() => null))?.get(market);
      // delisted, or no order book / no trades in 24h: the price is frozen, not a live market
      if (!ctx || ctx.delisted || ctx.mid === null || ctx.volume <= 0 || !Number.isFinite(ctx.mark) || ctx.mark <= 0) return null;
      return { market, dex, price: ctx.mark, volume: ctx.volume };
    }),
  );
  return found.filter(Boolean).sort((a, b) => b.volume - a.volume)[0] ?? null;
}

/**
 * The 24/7 futures price for a stock while its regular session is closed.
 * @param {string} symbol Upper-case ticker.
 * @returns {Promise<StockFuturesQuote | null>}
 * @throws {UpstreamError} When Hyperliquid can't be reached.
 */
export async function getStockFutures(symbol) {
  const best = await bestMarket(symbol);
  if (!best) return null;

  const stock = (await getQuotes([symbol]).catch(() => null))?.quotes?.[symbol];
  const base = stock?.price;
  if (!Number.isFinite(base) || base <= 0) return null; // can't verify it's the same asset
  const now = Date.now();
  if (stock.session && now >= stock.session.start && now < stock.session.end) return null; // market open
  if (Math.abs(best.price - base) / base > MAX_DEVIATION) return null; // different asset or split mismatch

  const change = best.price - base;
  return {
    symbol,
    market: best.market,
    venue: (await dexNames().catch(() => null))?.get(best.dex) ?? best.dex,
    price: best.price,
    time: now,
    change,
    changePct: (change / base) * 100,
    volume24h: best.volume,
  };
}
