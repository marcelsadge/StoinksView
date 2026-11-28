/**
 * Real market data from Yahoo Finance, fetched through the local Node server:
 *   GET /api/market/chart/:symbol   → bars for one symbol and timeframe
 *   GET /api/market/quotes?symbols= → quotes + sparklines for many symbols in one request
 * Requests time out, retry once on transient failures, and can be cancelled with an AbortSignal.
 */
const TIMEOUT_MS = 12_000;
const RETRY_DELAY_MS = 300;

export class LiveDataSource {
  id = 'live';

  async getSeries(symbol, timeframe, { signal, priority } = {}) {
    const url =
      `/api/market/chart/${encodeURIComponent(symbol)}` +
      `?range=${encodeURIComponent(timeframe.range)}&interval=${encodeURIComponent(timeframe.interval)}`;
    const body = await fetchJson(url, { signal, priority });
    if (!Array.isArray(body?.points) || body.points.length === 0) {
      throw marketError(`Yahoo Finance returned no ${timeframe.label} prices for ${symbol}.`, 204);
    }
    return { ...body, symbol: body.symbol || symbol, timeframe: timeframe.id, interval: timeframe.interval, source: 'live' };
  }

  async getQuotes(symbols, { signal } = {}) {
    const url = `/api/market/quotes?symbols=${symbols.map(encodeURIComponent).join(',')}`;
    const body = await fetchJson(url, { signal });
    const quotes = {};
    for (const [symbol, raw] of Object.entries(body?.quotes ?? {})) quotes[symbol] = toQuote(raw);
    return { quotes, missing: body?.missing ?? [], failed: body?.failed ?? {} };
  }
}

/** Server quote → the client's quote shape (also used for series metadata). */
export function toQuote(raw) {
  return {
    symbol: raw.symbol,
    name: raw.name,
    currency: raw.currency ?? 'USD',
    exchange: raw.exchange,
    price: raw.price,
    previousClose: raw.previousClose,
    change: raw.change,
    changePct: raw.changePercent,
    dayHigh: raw.dayHigh,
    dayLow: raw.dayLow,
    volume: raw.volume,
    time: raw.marketTime,
    fiftyTwoWeekHigh: raw.fiftyTwoWeekHigh,
    fiftyTwoWeekLow: raw.fiftyTwoWeekLow,
    spark: raw.spark ?? [],
    session: raw.session ?? null,
    source: 'live',
  };
}

function marketError(message, status) {
  return Object.assign(new Error(message), { status, code: status === 404 ? 'NOT_FOUND' : 'UPSTREAM' });
}

async function fetchJson(url, { signal, priority, retries = 1 } = {}) {
  for (let attempt = 0; ; attempt++) {
    try {
      const timeout = AbortSignal.timeout(TIMEOUT_MS);
      const combined = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal ?? timeout;
      const response = await fetch(url, { cache: 'no-store', signal: combined, priority: priority ?? 'auto' });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        const message =
          response.status === 404
            ? `We couldn't find a stock with that symbol.`
            : body?.error || `Market data request failed (HTTP ${response.status}).`;
        throw marketError(message, response.status);
      }
      return body;
    } catch (error) {
      if (signal?.aborted) throw signal.reason ?? error;
      if (error.name === 'TimeoutError') error = marketError('Timed out waiting for market data.', 504);
      const transient = !error.status || error.status >= 500 || error.status === 429;
      if (attempt >= retries || !transient) throw error.status ? error : marketError(`Couldn't reach the StoinksView server (${error.message}).`, 0);
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * (attempt + 1)));
    }
  }
}
