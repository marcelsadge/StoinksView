/**
 * Technical indicators as pure functions over arrays of closes (or bars). Outputs are aligned with
 * the input: values that can't be computed yet (warm-up period) are null.
 */

/** @typedef {import('../services/marketData/seriesUtils.js').Bar} Bar */

/**
 * Simple moving average.
 * @param {number[]} values Closes, oldest first.
 * @param {number} period Window length in bars.
 * @returns {(number | null)[]} Null for the first `period - 1` bars.
 */
export function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/**
 * Exponential moving average, seeded with the SMA of the first `period` values.
 * @param {number[]} values Closes, oldest first.
 * @param {number} period Smoothing period in bars (α = 2 / (period + 1)).
 * @returns {(number | null)[]} Null for the first `period - 1` bars (all null if there are fewer values).
 */
export function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let previous = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  out[period - 1] = previous;
  for (let i = period; i < values.length; i++) {
    previous = values[i] * k + previous * (1 - k);
    out[i] = previous;
  }
  return out;
}

/**
 * Relative Strength Index with Wilder's smoothing (as TradingView and most charting tools compute it).
 * @param {number[]} values Closes, oldest first.
 * @param {number} [period=14] Smoothing period in bars.
 * @returns {(number | null)[]} 0–100; null for the first `period` bars.
 */
export function rsi(values, period = 14) {
  const out = new Array(values.length).fill(null);
  if (values.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const change = values[i] - values[i - 1];
    if (change > 0) gain += change;
    else loss -= change;
  }
  gain /= period;
  loss /= period;
  const value = () => (loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss));
  out[period] = value();
  for (let i = period + 1; i < values.length; i++) {
    const change = values[i] - values[i - 1];
    gain = (gain * (period - 1) + Math.max(change, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-change, 0)) / period;
    out[i] = value();
  }
  return out;
}

/**
 * Simple moving average of a series with gaps: null until `period` values in a row are available.
 * @param {(number | null)[]} values
 * @param {number} period
 * @returns {(number | null)[]}
 */
export function smaOfSeries(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  let run = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) {
      sum = 0;
      run = 0;
      continue;
    }
    sum += v;
    run++;
    if (run > period) sum -= values[i - period];
    if (run >= period) out[i] = sum / period;
  }
  return out;
}

/**
 * Bollinger Bands: SMA ± `multiplier` population standard deviations.
 * @param {number[]} values Closes, oldest first.
 * @param {number} [period=20] Window length in bars.
 * @param {number} [multiplier=2] Band width in standard deviations.
 * @returns {{ middle: (number | null)[], upper: (number | null)[], lower: (number | null)[] }}
 */
export function bollinger(values, period = 20, multiplier = 2) {
  const middle = sma(values, period);
  const upper = new Array(values.length).fill(null);
  const lower = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    const mean = middle[i];
    let variance = 0;
    for (let j = i - period + 1; j <= i; j++) variance += (values[j] - mean) ** 2;
    const sd = Math.sqrt(variance / period);
    upper[i] = mean + multiplier * sd;
    lower[i] = mean - multiplier * sd;
  }
  return { middle, upper, lower };
}

/**
 * Volume-weighted average price, anchored at the first bar of the visible range.
 * Uses the typical price (high + low + close) / 3; bars before any volume use their typical price.
 * @param {Bar[]} points Bars, oldest first.
 * @returns {number[]}
 */
export function vwap(points) {
  let priceVolume = 0;
  let volume = 0;
  return points.map((p) => {
    const typical = (p.h + p.l + p.c) / 3;
    const v = p.v || 0;
    priceVolume += typical * v;
    volume += v;
    return volume > 0 ? priceVolume / volume : typical;
  });
}

/**
 * Least-squares line through the values (x = bar index).
 * @param {number[]} values
 * @returns {{ slope: number, intercept: number, line: number[] }} `line` holds the fitted value at each index.
 */
export function linearRegression(values) {
  const n = values.length;
  if (n < 2) return { slope: 0, intercept: values[0] ?? 0, line: values.slice() };
  let sx = 0;
  let sy = 0;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sx += i;
    sy += values[i];
    sxy += i * values[i];
    sxx += i * i;
  }
  const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  const intercept = (sy - slope * sx) / n;
  return { slope, intercept, line: values.map((_, i) => intercept + slope * i) };
}
