/**
 * Yahoo Finance client. Uses the public, keyless endpoints that open-source libraries such as
 * yfinance rely on:
 *   /v8/finance/chart/:symbol      OHLCV bars + quote metadata for one symbol
 *   /v7/finance/spark?symbols=…    quote metadata + closes for up to 20 symbols per request
 *
 * Speed: identical concurrent requests share one upstream call, results are cached briefly and
 * served stale-while-revalidate, and quote batches are split into parallel chunks.
 */
const HOSTS = ['https://query1.finance.yahoo.com', 'https://query2.finance.yahoo.com'];
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const TIMEOUT_MS = 8_000;
const SPARK_BATCH_LIMIT = 20; // Yahoo rejects larger spark batches with HTTP 400
const MAX_CACHE_ENTRIES = 2_000;

export class UpstreamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

// ---- generic cache: fresh → serve; stale → serve and refresh in the background; older → fetch -------

const cache = new Map(); // key → { data, fetchedAt }
const inflight = new Map(); // key → Promise

function load(key, loader) {
  if (!inflight.has(key)) {
    const promise = loader()
      .then((data) => {
        cache.set(key, { data, fetchedAt: Date.now() });
        if (cache.size > MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
        return data;
      })
      .finally(() => inflight.delete(key));
    inflight.set(key, promise);
  }
  return inflight.get(key);
}

function cached(key, { fresh, stale }, loader) {
  const entry = cache.get(key);
  const age = entry ? Date.now() - entry.fetchedAt : Infinity;
  if (age < fresh) return Promise.resolve(entry.data);
  if (age < stale) {
    load(key, loader).catch(() => {}); // revalidate in the background
    return Promise.resolve(entry.data);
  }
  return load(key, loader);
}

async function fetchJson(path) {
  let lastError = null;
  for (const host of HOSTS) {
    try {
      const response = await fetch(host + path, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 404) {
        const body = await response.json().catch(() => null);
        throw new UpstreamError(body?.chart?.error?.description || 'Symbol not found', 404);
      }
      if (!response.ok) {
        lastError = new UpstreamError(`Yahoo Finance responded with HTTP ${response.status}`, response.status === 429 ? 429 : 502);
        continue; // try the other host
      }
      return await response.json();
    } catch (error) {
      if (error.status === 404) throw error;
      if (error.name === 'TimeoutError') lastError = new UpstreamError('Yahoo Finance did not respond in time', 504);
      else if (error instanceof UpstreamError) lastError = error;
      else lastError = new UpstreamError(`Could not reach Yahoo Finance (${error.cause?.code || error.message})`, 502);
    }
  }
  throw lastError ?? new UpstreamError('Market data unavailable');
}

// ---- chart ------------------------------------------------------------------------------------

function chartTtl(range) {
  if (range === '1d') return { fresh: 5_000, stale: 60_000 };
  if (range === '5d' || range === '1mo') return { fresh: 30_000, stale: 5 * 60_000 };
  return { fresh: 5 * 60_000, stale: 60 * 60_000 };
}

export function getChart(symbol, range, interval) {
  return cached(`chart|${symbol}|${range}|${interval}`, chartTtl(range), async () => {
    const body = await fetchJson(
      `/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`,
    );
    const result = body?.chart?.result?.[0];
    if (!result) throw new UpstreamError(body?.chart?.error?.description || `No data found for ${symbol}`, 404);
    return normalizeChart(result, symbol);
  });
}

// ---- batch quotes (spark) ---------------------------------------------------------------------

const QUOTE_FRESH_MS = 4_000;
const QUOTE_STALE_MS = 30_000;
const NOT_FOUND_TTL_MS = 5 * 60_000;
const quoteCache = new Map(); // `${symbol}|${range}|${interval}` → { data (quote | null), fetchedAt }
const quoteInflight = new Map(); // same key → Promise<quote | null>

/**
 * Quotes for many symbols at once. Returns { quotes: {SYM: quote}, missing: [...], failed: {SYM: message} }.
 * Unknown symbols land in `missing`; symbols whose batch failed upstream land in `failed`.
 */
export async function getQuotes(symbols, range = '1d', interval = '5m') {
  const unique = [...new Set(symbols)];
  const now = Date.now();
  const quotes = {};
  const missing = [];
  const failed = {};
  const toFetch = [];
  const toRefresh = [];
  const waits = [];

  for (const symbol of unique) {
    const key = `${symbol}|${range}|${interval}`;
    const entry = quoteCache.get(key);
    const age = entry ? now - entry.fetchedAt : Infinity;
    const settle = (data) => {
      if (data) quotes[symbol] = data;
      else missing.push(symbol);
    };
    if (entry && (age < QUOTE_FRESH_MS || (entry.data === null && age < NOT_FOUND_TTL_MS))) {
      settle(entry.data);
    } else if (entry?.data && age < QUOTE_STALE_MS) {
      settle(entry.data); // serve stale instantly, refresh in the background
      if (!quoteInflight.has(key)) toRefresh.push(symbol);
    } else if (quoteInflight.has(key)) {
      waits.push(
        quoteInflight.get(key).then(settle, (error) => {
          failed[symbol] = error.message;
        }),
      );
    } else {
      toFetch.push(symbol);
    }
  }

  for (const chunk of chunks(toRefresh, SPARK_BATCH_LIMIT)) fetchSparkChunk(chunk, range, interval).catch(() => {});
  for (const chunk of chunks(toFetch, SPARK_BATCH_LIMIT)) {
    const request = fetchSparkChunk(chunk, range, interval);
    for (const symbol of chunk) {
      waits.push(
        request.then(
          (result) => {
            if (result[symbol]) quotes[symbol] = result[symbol];
            else missing.push(symbol);
          },
          (error) => {
            failed[symbol] = error.message;
          },
        ),
      );
    }
  }
  await Promise.all(waits);

  if (!Object.keys(quotes).length && Object.keys(failed).length) {
    throw new UpstreamError(Object.values(failed)[0]);
  }
  return { quotes, missing, failed };
}

function fetchSparkChunk(chunk, range, interval) {
  const request = fetchJson(`/v7/finance/spark?symbols=${chunk.map(encodeURIComponent).join(',')}&range=${range}&interval=${interval}`)
    .catch((error) => {
      if (error.status === 404) return null; // a batch of only unknown symbols: report them as missing
      throw error;
    })
    .then((body) => {
      const result = {};
      for (const item of body?.spark?.result ?? []) {
        const response = item?.response?.[0];
        if (!response?.meta) continue;
        result[String(item.symbol || response.meta.symbol).toUpperCase()] = normalizeQuote(response);
      }
      const fetchedAt = Date.now();
      for (const symbol of chunk) quoteCache.set(`${symbol}|${range}|${interval}`, { data: result[symbol] ?? null, fetchedAt });
      if (quoteCache.size > MAX_CACHE_ENTRIES) quoteCache.delete(quoteCache.keys().next().value);
      return result;
    },
  );
  for (const symbol of chunk) {
    const key = `${symbol}|${range}|${interval}`;
    const perSymbol = request.then((result) => result[symbol] ?? null);
    perSymbol.catch(() => {});
    quoteInflight.set(key, perSymbol);
    request.finally(() => quoteInflight.delete(key)).catch(() => {});
  }
  return request;
}

function* chunks(list, size) {
  for (let i = 0; i < list.length; i += size) yield list.slice(i, i + size);
}

// ---- normalization ----------------------------------------------------------------------------

const finite = (value, fallback = null) => (Number.isFinite(value) ? value : fallback);

/** Quote fields shared by chart and spark responses (both carry the same `meta` block). */
function quoteFields(meta, fallbackSymbol, lastClose) {
  const price = finite(meta.regularMarketPrice, lastClose);
  const previousClose = finite(meta.chartPreviousClose, finite(meta.previousClose));
  const change = Number.isFinite(price) && Number.isFinite(previousClose) ? price - previousClose : null;
  return {
    symbol: meta.symbol || fallbackSymbol,
    name: meta.longName || meta.shortName || meta.symbol || fallbackSymbol,
    currency: meta.currency || 'USD',
    exchange: meta.fullExchangeName || meta.exchangeName || '',
    instrumentType: meta.instrumentType || '',
    timezone: meta.exchangeTimezoneName || 'America/New_York',
    price,
    previousClose,
    change,
    changePercent: change !== null && previousClose ? (change / previousClose) * 100 : null,
    dayHigh: finite(meta.regularMarketDayHigh),
    dayLow: finite(meta.regularMarketDayLow),
    volume: finite(meta.regularMarketVolume),
    marketTime: Number.isFinite(meta.regularMarketTime) ? meta.regularMarketTime * 1000 : null,
    fiftyTwoWeekHigh: finite(meta.fiftyTwoWeekHigh),
    fiftyTwoWeekLow: finite(meta.fiftyTwoWeekLow),
  };
}

/** The regular session the bars belong to (sizes the 1D x axis); null when it doesn't match. */
function sessionOf(meta, lastTime) {
  const regular = meta.currentTradingPeriod?.regular;
  if (!regular?.start || !regular?.end || !Number.isFinite(lastTime)) return null;
  const session = { start: regular.start * 1000, end: regular.end * 1000 };
  // Before the open Yahoo pairs yesterday's bars with today's period; ignore it then.
  return lastTime >= session.start - 60_000 && lastTime <= session.end ? session : null;
}

export function normalizeChart(result, symbol) {
  const meta = result.meta ?? {};
  const timestamps = result.timestamp ?? [];
  const quote = result.indicators?.quote?.[0] ?? {};
  const points = [];
  for (let i = 0; i < timestamps.length; i++) {
    const close = quote.close?.[i];
    if (!Number.isFinite(close)) continue;
    const open = finite(quote.open?.[i], close);
    const high = finite(quote.high?.[i], Math.max(open, close));
    const low = finite(quote.low?.[i], Math.min(open, close));
    points.push({ t: timestamps[i] * 1000, o: open, h: Math.max(high, open, close), l: Math.min(low, open, close), c: close, v: finite(quote.volume?.[i], 0) });
  }
  snapToOfficialPrice(points.at(-1), meta);
  const lastTime = points.at(-1)?.t;
  return { ...quoteFields(meta, symbol, points.at(-1)?.c ?? null), session: sessionOf(meta, lastTime), points };
}

/**
 * The newest bar's close is the last trade in that bar, which can differ from the official price
 * (e.g. the closing auction). Snap it so the chart ends exactly at the price shown everywhere else.
 */
function snapToOfficialPrice(last, meta) {
  const price = finite(meta.regularMarketPrice);
  if (!last || price === null || !Number.isFinite(meta.regularMarketTime) || meta.regularMarketTime * 1000 < last.t) return;
  last.c = price;
  if (last.h !== undefined) last.h = Math.max(last.h, price);
  if (last.l !== undefined) last.l = Math.min(last.l, price);
}

export function normalizeQuote(result) {
  const meta = result.meta ?? {};
  const timestamps = result.timestamp ?? [];
  const closes = result.indicators?.quote?.[0]?.close ?? [];
  const spark = [];
  for (let i = 0; i < timestamps.length; i++) {
    if (Number.isFinite(closes[i])) spark.push({ t: timestamps[i] * 1000, c: closes[i] });
  }
  snapToOfficialPrice(spark.at(-1), meta);
  return { ...quoteFields(meta, meta.symbol, spark.at(-1)?.c ?? null), session: sessionOf(meta, spark.at(-1)?.t), spark };
}
