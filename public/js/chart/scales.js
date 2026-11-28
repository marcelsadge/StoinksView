/**
 * Coordinate mapping for the chart. The x axis is bar-index based (like Robinhood, so nights and
 * weekends don't leave gaps); TimeIndex converts timestamps to fractional bar indexes, including
 * times beyond the data (for forecasts) by extrapolating with the typical bar spacing.
 */
export class LinearScale {
  constructor(domainMin, domainMax, rangeMin, rangeMax) {
    this.d0 = domainMin;
    this.d1 = domainMax;
    this.r0 = rangeMin;
    this.r1 = rangeMax;
  }

  map(value) {
    const span = this.d1 - this.d0 || 1;
    return this.r0 + ((value - this.d0) / span) * (this.r1 - this.r0);
  }

  invert(pixel) {
    const span = this.r1 - this.r0 || 1;
    return this.d0 + ((pixel - this.r0) / span) * (this.d1 - this.d0);
  }
}

/** "Nice" tick values (1/2/5 × 10^n steps) covering [min, max]. */
export function niceTicks(min, max, count = 5) {
  if (!(max > min)) return [min];
  const rawStep = (max - min) / count;
  const exponent = Math.floor(Math.log10(rawStep));
  const fraction = rawStep / 10 ** exponent;
  const niceFraction = fraction < 1.5 ? 1 : fraction < 3 ? 2 : fraction < 7 ? 5 : 10;
  const step = niceFraction * 10 ** exponent;
  const ticks = [];
  for (let value = Math.ceil(min / step) * step; value <= max + step * 1e-9; value += step) {
    ticks.push(Number(value.toFixed(10)));
  }
  return ticks;
}

export class TimeIndex {
  constructor(points) {
    this.times = points.map((p) => p.t);
    this.step = medianStep(this.times);
  }

  get length() {
    return this.times.length;
  }

  /** Fractional bar index for a timestamp. */
  toIndex(t) {
    const times = this.times;
    const n = times.length;
    if (n === 0) return 0;
    if (t <= times[0]) return (t - times[0]) / this.step;
    if (t >= times[n - 1]) return n - 1 + (t - times[n - 1]) / this.step;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= t) lo = mid;
      else hi = mid;
    }
    return lo + (t - times[lo]) / (times[hi] - times[lo]);
  }

  nearestIndex(t) {
    return Math.max(0, Math.min(this.times.length - 1, Math.round(this.toIndex(t))));
  }

  /** True if `t` falls on the visible data (within half a bar of either end). */
  contains(t, slackBars = 0.5) {
    if (this.times.length === 0) return false;
    const index = this.toIndex(t);
    return index >= -slackBars && index <= this.times.length - 1 + slackBars;
  }
}

function medianStep(times) {
  if (times.length < 2) return 5 * 60 * 1000;
  const diffs = [];
  for (let i = 1; i < times.length; i++) diffs.push(times[i] - times[i - 1]);
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)] || 60_000;
}
