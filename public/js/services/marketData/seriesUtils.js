/**
 * Pure helpers for price series. A series looks like:
 *   { symbol, name, currency, timeframe, interval, source, previousClose, session?, points: [{ t, o, h, l, c, v }] }
 * where `t` is a UTC millisecond timestamp.
 */

/** Baseline for "change": previous close on 1D, the close just before the range otherwise. */
export function referencePrice(series) {
  if (Number.isFinite(series?.previousClose)) return series.previousClose;
  const first = series?.points?.[0];
  return first ? first.o : NaN;
}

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

/** Merge consecutive bars that share a key (e.g. same week) into single OHLCV bars. */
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

/** Reduce to at most `maxPoints` bars by aggregating evenly sized buckets. */
export function downsample(points, maxPoints) {
  if (points.length <= maxPoints) return points.slice();
  const size = Math.ceil(points.length / maxPoints);
  const out = [];
  for (let i = 0; i < points.length; i += size) out.push(aggregateBars(points.slice(i, i + size)));
  return out;
}

/** Close of the last bar at or before `t` (or the first bar's open if `t` precedes the data). */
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

/** Quote derived from a 1D series (used in the offline demo mode). */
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

export function intervalToMs(interval) {
  return INTERVAL_MS[interval] ?? null;
}

/**
 * Merge a real-time tick into a series in place: update the newest bar, or open a new bar when
 * the tick starts a new interval. Returns true if the series changed.
 *   intraday bars: buckets align to the session open, or to the last complete bar (Yahoo stamps the
 *                  in-progress bar with its latest trade time, so the newest bar is often off-grid)
 *   daily+ bars:   only today's (last) bar is updated; the next refresh brings new bars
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

function updateBar(bar, price, volumeDelta) {
  bar.c = price;
  if (price > bar.h) bar.h = price;
  if (price < bar.l) bar.l = price;
  if (volumeDelta > 0) bar.v += volumeDelta;
}
