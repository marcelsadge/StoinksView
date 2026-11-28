/**
 * Pure helpers for price series, plus the shared market-data shapes ({@link Bar}, {@link Series},
 * {@link Quote}) used across the app.
 */

/**
 * One OHLCV bar.
 * @typedef {object} Bar
 * @property {number} t Bar start time (epoch milliseconds, UTC).
 * @property {number} o Open.
 * @property {number} h High.
 * @property {number} l Low.
 * @property {number} c Close; for the bar still in progress, the latest price.
 * @property {number} [v] Volume in shares.
 */

/**
 * Regular-hours trading window of the day a 1D series covers.
 * @typedef {object} Session
 * @property {number} start Session open (epoch milliseconds).
 * @property {number} end Session close (epoch milliseconds).
 */

/**
 * Bars for one symbol and timeframe. Live series also carry the quote fields the server sends with
 * the chart (`price`, `exchange`, `dayHigh`, `fiftyTwoWeekHigh`, …).
 * @typedef {object} Series
 * @property {string} symbol Ticker symbol.
 * @property {string} [name] Company or fund name.
 * @property {string} [currency] ISO currency code (USD when absent).
 * @property {string} timeframe Timeframe id, e.g. `1D`.
 * @property {string} interval Bar size, e.g. `5m` or `1d`.
 * @property {'live' | 'simulated'} source Where the prices came from.
 * @property {number} [previousClose] Prior session's close; the 1D change baseline.
 * @property {number} [price] Latest price (kept current by real-time ticks).
 * @property {Session | null} [session] Regular session window, for intraday series.
 * @property {Bar[]} points Bars, oldest first.
 * @property {string} [exchange] Live only: listing exchange.
 * @property {number | null} [dayHigh] Live only: today's high.
 * @property {number | null} [dayLow] Live only: today's low.
 * @property {number | null} [volume] Live only: shares traded today.
 * @property {number | null} [marketTime] Live only: when `price` was set (epoch milliseconds).
 * @property {number | null} [fiftyTwoWeekHigh] Live only.
 * @property {number | null} [fiftyTwoWeekLow] Live only.
 */

/**
 * Pre-market or after-hours price, shown on a second line under the regular-session price.
 * @typedef {object} ExtendedQuote
 * @property {number} price
 * @property {number} time Epoch milliseconds.
 * @property {'pre' | 'post'} session Which extended session the price is from.
 * @property {number} change Change from the regular-session price.
 * @property {number} changePct Change in percent.
 */

/**
 * Latest price and day statistics for one symbol.
 * @typedef {object} Quote
 * @property {string} symbol Ticker symbol.
 * @property {string} [name] Company or fund name.
 * @property {string} currency ISO currency code.
 * @property {string} [exchange] Listing exchange code.
 * @property {number} price Latest regular-session price.
 * @property {number} previousClose Prior session's close.
 * @property {number} change `price - previousClose`.
 * @property {number} changePct Change in percent.
 * @property {number} [dayHigh]
 * @property {number} [dayLow]
 * @property {number} [volume] Shares traded today.
 * @property {number} [time] When `price` was set (epoch milliseconds).
 * @property {number} [fiftyTwoWeekHigh]
 * @property {number} [fiftyTwoWeekLow]
 * @property {Array<{ t: number, c: number }>} spark Today's prices for sparklines (full {@link Bar}s in demo mode).
 * @property {Session | null} session Today's regular session, when known.
 * @property {'live' | 'simulated'} source Where the price came from.
 * @property {ExtendedQuote | null} [extended] Pre-market / after-hours price from real-time ticks; null during regular hours.
 */

/**
 * Statistics over a series' bars.
 * @typedef {object} SeriesSummary
 * @property {Bar} first Oldest bar.
 * @property {Bar} last Newest bar.
 * @property {Bar} high Bar with the highest high.
 * @property {Bar} low Bar with the lowest low.
 * @property {number} volume Total volume.
 * @property {number} count Number of bars.
 * @property {number} reference Change baseline (see {@link referencePrice}).
 * @property {number} change Last close minus the reference.
 * @property {number} changePct Change in percent.
 * @property {'up' | 'down'} trend Sign of the change (flat counts as up).
 */

/**
 * Baseline for "change": previous close on 1D, the close just before the range otherwise.
 * @param {Partial<Series> | null | undefined} series
 * @returns {number} The baseline, or NaN for an empty series.
 */
export function referencePrice(series) {
  if (Number.isFinite(series?.previousClose)) return series.previousClose;
  const first = series?.points?.[0];
  return first ? first.o : NaN;
}

/**
 * Compute range statistics for a series.
 * @param {Partial<Series> | null | undefined} series
 * @returns {SeriesSummary | null} Null when the series has no bars.
 */
export function summarizeSeries(series) {
  const points = series?.points ?? [];
  if (points.length === 0) return null;
  const first = points[0];
  const last = points[points.length - 1];
  let high = first;
  let low = first;
  let volume = 0;
  for (const p of points) {
    if (p.h > high.h) high = p;
    if (p.l < low.l) low = p;
    volume += p.v || 0;
  }
  const reference = referencePrice(series);
  const change = last.c - reference;
  const changePct = reference ? (change / reference) * 100 : 0;
  return { first, last, high, low, volume, count: points.length, reference, change, changePct, trend: change >= 0 ? 'up' : 'down' };
}

/**
 * Combine consecutive bars into one: first open, highest high, lowest low, last close, summed volume.
 * @param {Bar[]} bars At least one bar, oldest first.
 * @returns {Bar} A bar stamped with the first bar's time.
 */
export function aggregateBars(bars) {
  let high = -Infinity;
  let low = Infinity;
  let volume = 0;
  for (const bar of bars) {
    if (bar.h > high) high = bar.h;
    if (bar.l < low) low = bar.l;
    volume += bar.v || 0;
  }
  return { t: bars[0].t, o: bars[0].o, h: high, l: low, c: bars[bars.length - 1].c, v: volume };
}

/**
 * Merge consecutive bars that share a key (e.g. same week) into single OHLCV bars.
 * @param {Bar[]} points Bars, oldest first.
 * @param {(bar: Bar) => unknown} keyOf Bucket key of a bar; a new bar starts whenever it changes.
 * @returns {Bar[]}
 */
export function groupConsecutive(points, keyOf) {
  const out = [];
  let bucket = [];
  let currentKey;
  for (const point of points) {
    const key = keyOf(point);
    if (bucket.length && key !== currentKey) {
      out.push(aggregateBars(bucket));
      bucket = [];
    }
    currentKey = key;
    bucket.push(point);
  }
  if (bucket.length) out.push(aggregateBars(bucket));
  return out;
}

/**
 * Reduce to at most `maxPoints` bars by aggregating evenly sized buckets.
 * @param {Bar[]} points Bars, oldest first.
 * @param {number} maxPoints Upper bound on the result length.
 * @returns {Bar[]} A new array (a copy when no reduction is needed).
 */
export function downsample(points, maxPoints) {
  if (points.length <= maxPoints) return points.slice();
  const size = Math.ceil(points.length / maxPoints);
  const out = [];
  for (let i = 0; i < points.length; i += size) out.push(aggregateBars(points.slice(i, i + size)));
  return out;
}

/**
 * Close of the last bar at or before `t` (or the first bar's open if `t` precedes the data).
 * Uses binary search, so `points` must be sorted by time.
 * @param {Bar[]} points Bars, oldest first.
 * @param {number} t Epoch milliseconds.
 * @returns {number} The price, or NaN when there are no bars.
 */
export function valueAtTime(points, t) {
  if (points.length === 0) return NaN;
  if (t < points[0].t) return points[0].o;
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid].t <= t) lo = mid;
    else hi = mid - 1;
  }
  return points[lo].c;
}

/**
 * Quote derived from a 1D series (used in the offline demo mode).
 * @param {Series} series A 1D series.
 * @returns {Quote | null} Null when the series has no bars.
 */
export function quoteFromSeries(series) {
  const summary = summarizeSeries(series);
  if (!summary) return null;
  return {
    symbol: series.symbol,
    name: series.name,
    currency: series.currency ?? 'USD',
    price: summary.last.c,
    previousClose: summary.reference,
    change: summary.change,
    changePct: summary.changePct,
    dayHigh: summary.high.h,
    dayLow: summary.low.l,
    volume: summary.volume,
    time: summary.last.t,
    spark: series.points,
    session: series.session ?? null,
    source: series.source,
  };
}

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
/** Bar length of each Yahoo interval. Months are treated as 31 days (an upper bound). */
const INTERVAL_MS = {
  '1m': MINUTE_MS,
  '2m': 2 * MINUTE_MS,
  '5m': 5 * MINUTE_MS,
  '15m': 15 * MINUTE_MS,
  '30m': 30 * MINUTE_MS,
  '60m': 60 * MINUTE_MS,
  '90m': 90 * MINUTE_MS,
  '1h': 60 * MINUTE_MS,
  '1d': DAY_MS,
  '5d': 5 * DAY_MS,
  '1wk': 7 * DAY_MS,
  '1mo': 31 * DAY_MS,
};

/**
 * Length of a bar interval.
 * @param {string} interval Yahoo interval, e.g. `5m`, `1d`, `1wk`.
 * @returns {number | null} Milliseconds, or null for an unknown interval.
 */
export function intervalToMs(interval) {
  return INTERVAL_MS[interval] ?? null;
}

/**
 * Merge a real-time tick into a series in place: update the newest bar, or open a new bar when
 * the tick starts a new interval. Returns true if the series changed.
 *   intraday bars: buckets align to the session open, or to the last complete bar (Yahoo stamps the
 *                  in-progress bar with its latest trade time, so the newest bar is often off-grid)
 *   daily+ bars:   only today's (last) bar is updated; the next refresh brings new bars
 * @param {Series} series Series to update (mutated). Also used on a quote's sparkline, wrapped as
 *   `{ points: spark, interval: '5m', session }`.
 * @param {{ price: number, time: number }} tick Trade price and time (epoch milliseconds).
 * @param {number} [volumeDelta=0] Shares traded since the previous tick.
 * @returns {boolean} True if the series changed.
 */
export function applyTick(series, tick, volumeDelta = 0) {
  const points = series?.points;
  if (!points?.length || !Number.isFinite(tick.price) || !Number.isFinite(tick.time)) return false;
  const last = points[points.length - 1];
  const interval = intervalToMs(series.interval);
  if (!interval || tick.time < last.t) return false;
  const price = tick.price;

  if (interval < DAY_MS) {
    if (series.session && tick.time > series.session.end) return false; // outside the charted session
    const anchor = series.session?.start ?? (points.length >= 2 ? points[points.length - 2].t : last.t);
    const bucketOf = (time) => anchor + Math.floor((time - anchor) / interval) * interval;
    const bucket = bucketOf(tick.time);
    if (bucket <= bucketOf(last.t)) updateBar(last, price, volumeDelta);
    else points.push({ t: bucket, o: price, h: price, l: price, c: price, v: Math.max(0, volumeDelta) });
  } else {
    const sameBar =
      interval === DAY_MS ? new Date(tick.time).toISOString().slice(0, 10) === new Date(last.t).toISOString().slice(0, 10) : tick.time - last.t < interval;
    if (!sameBar) return false;
    updateBar(last, price, volumeDelta);
  }
  series.price = price;
  return true;
}

/**
 * Fold a trade into an existing bar (mutates it).
 * @param {Bar} bar
 * @param {number} price
 * @param {number} volumeDelta Shares traded since the previous tick; ignored unless positive.
 */
function updateBar(bar, price, volumeDelta) {
  bar.c = price;
  if (price > bar.h) bar.h = price;
  if (price < bar.l) bar.l = price;
  if (volumeDelta > 0) bar.v += volumeDelta;
}
