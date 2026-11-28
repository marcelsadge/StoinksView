import { INDICATOR_PRESETS, OVERLAY_PALETTE, indicatorPeriod } from '../config.js';
import { formatPrice, roundPrice } from '../utils/format.js';
import { bollinger, ema, linearRegression, sma, vwap } from './indicators.js';
import { isValidColor } from './colors.js';

/**
 * Overlay model. A *spec* is the serializable description stored per symbol (what the user or the
 * AI asked for, with times as UTC ms). `resolveOverlays` turns specs + the visible bars into drawing
 * primitives for the renderer:
 *
 *   line    { values[] }            hline   { price }          marker  { i, price, text, position }
 *   band    { upper[], lower[], middle[] }   hzone { low, high }   vzone { i0, i1 }
 *   segment { i0, p0, i1, p1, extend }       path  { pts: [{ i, v }] }
 */

/** @typedef {import('../services/marketData/seriesUtils.js').Bar} Bar */
/** @typedef {import('./scales.js').TimeIndex} TimeIndex */

/** @typedef {'indicator' | 'price_line' | 'price_zone' | 'time_zone' | 'marker' | 'trendline' | 'series' | 'daily_sma' | 'macro_series' | 'std_dev_channel'} OverlayType */
/** @typedef {'sma' | 'ema' | 'bollinger' | 'vwap' | 'linear_regression'} IndicatorKind */
/** @typedef {'solid' | 'dashed' | 'dotted'} LineStyle */

/**
 * Serializable overlay description, stored per symbol. Times are epoch milliseconds (UTC). Which
 * optional fields are set depends on `type`:
 * - `indicator`: `kind`, `period` (sma/ema/bollinger), `stdDev` (bollinger)
 * - `price_line`: `price`, `style`
 * - `price_zone`: `low`, `high`
 * - `time_zone`: `start`, `end`
 * - `marker`: `time`, `price` (null = that bar's close), `text`, `position`
 * - `trendline`: `t1`, `p1`, `t2`, `p2` (t1 ≤ t2), `extend`
 * - `series`: `points`, `style`
 * - `daily_sma`: `period` (trading days); drawn from daily closes, see {@link resolveOverlays}
 * - `macro_series`: `source`, `offsetDays`; an economic series shifted forward in time and scaled
 *   to fit the price range on screen, see {@link resolveOverlays}
 * - `std_dev_channel`: `days`, `levels`, `halfColor`; a regression trend of the last `days` of daily
 *   closes with standard deviation lines around it, see {@link resolveOverlays}
 * @typedef {object} OverlaySpec
 * @property {string} id Unique per symbol, e.g. `o3`.
 * @property {OverlayType} type
 * @property {string} color CSS color.
 * @property {string} [label] Legend text.
 * @property {IndicatorKind} [kind]
 * @property {number} [period]
 * @property {number} [stdDev]
 * @property {number | null} [price]
 * @property {LineStyle} [style]
 * @property {number} [low]
 * @property {number} [high]
 * @property {number} [start]
 * @property {number} [end]
 * @property {number} [time]
 * @property {string} [text]
 * @property {'above' | 'below'} [position]
 * @property {number} [t1]
 * @property {number} [p1]
 * @property {number} [t2]
 * @property {number} [p2]
 * @property {boolean} [extend] Extend the trend line to the chart's right edge.
 * @property {boolean} [locked] Shown in the legend without a remove button (chart indicators from the Indicators panel).
 * @property {Array<{ t: number, v: number }>} [points]
 * @property {string} [source] `macro_series`: key of the series, e.g. `global-m2`.
 * @property {number} [offsetDays] `macro_series`: days the series is shifted later in time.
 * @property {'usd_compact'} [valueFormat] How the legend shows values (default: as a price).
 * @property {number} [days] `std_dev_channel`: calendar days of daily closes the channel is fitted to.
 * @property {Array<{ sigma: number, color: string }>} [levels] `std_dev_channel`: the solid lines,
 *   by distance from the trend in standard deviations (0 = the trend itself); drawn above and below.
 * @property {string} [halfColor] `std_dev_channel`: color of the dashed lines halfway between levels.
 */

/**
 * Drawing primitive produced from a spec for the bars on screen. x positions are fractional bar
 * indexes (`i*`), y positions are prices. Which fields are set depends on `kind` (see the module
 * comment).
 * @typedef {object} ResolvedOverlay
 * @property {string} id Id of the spec it came from.
 * @property {'line' | 'band' | 'hline' | 'hzone' | 'vzone' | 'marker' | 'segment' | 'path'} kind
 * @property {string} color
 * @property {string} [label]
 * @property {number[]} [dash] Canvas line-dash pattern.
 * @property {(number | null)[]} [values] `line`: one value per bar.
 * @property {(number | null)[]} [upper] `band`
 * @property {(number | null)[]} [lower] `band`
 * @property {(number | null)[]} [middle] `band`
 * @property {number} [price] `hline`, `marker`
 * @property {number} [low] `hzone`
 * @property {number} [high] `hzone`
 * @property {number} [i] `marker`: bar index.
 * @property {string} [text] `marker`
 * @property {'above' | 'below'} [position] `marker`
 * @property {number} [i0] `vzone`, `segment`
 * @property {number} [i1] `vzone`, `segment`
 * @property {number} [p0] `segment`
 * @property {number} [p1] `segment`
 * @property {boolean} [extend] `segment`
 * @property {Array<{ i: number, v: number }>} [pts] `path`
 * @property {number} [opacity] `line`: stroke opacity, 0–1 (default 1).
 * @property {number} [width] `line`: stroke width in CSS pixels (default 1.6).
 * @property {(number | null)[]} [rawValues] `line`: the series' own values when `values` were
 *   rescaled to fit the price axis (legend and hover show these).
 * @property {boolean} [endLabels] `line`: print the value at both ends of the line.
 * @property {boolean} [fit] `line`: false keeps the line out of the y-axis fit (default true).
 */

/** Indicator moving averages are drawn faint and thin so the price line stays the focus. */
const DAILY_SMA_OPACITY = 0.75;
const DAILY_SMA_WIDTH = 1.3;
/** Economic series (e.g. Global M2) are drawn a little bolder than the moving averages. */
const MACRO_WIDTH = 1.8;
/** Line width of weekly moving averages (e.g. the Bull Market Support Band). */
const WEEKLY_MA_WIDTH = 1.6;
const DAY_MS = 24 * 60 * 60 * 1000;
/** @type {(t: number) => number} Midnight UTC of the day `t` falls on. */
const startOfUtcDay = (t) => t - (((t % DAY_MS) + DAY_MS) % DAY_MS);

/** @type {IndicatorKind[]} */
export const INDICATOR_KINDS = ['sma', 'ema', 'bollinger', 'vwap', 'linear_regression'];
/** @type {LineStyle[]} */
export const LINE_STYLES = ['solid', 'dashed', 'dotted'];
/** Canvas `setLineDash` pattern for each line style. */
export const DASH_PATTERNS = { solid: [], dashed: [6, 4], dotted: [1.5, 3.5] };

/** Default legend label per indicator kind. */
const INDICATOR_LABELS = {
  sma: (s) => `SMA ${s.period}`,
  ema: (s) => `EMA ${s.period}`,
  bollinger: (s) => `BB ${s.period}, ${s.stdDev}`,
  vwap: () => 'VWAP',
  linear_regression: () => 'Trend',
};

/** @type {(value: number, min: number, max: number) => number} */
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Accepts ISO 8601 strings, plain dates (matched to the bar on that date), epoch seconds/ms, or the
 * keywords first | last | high | low.
 * @param {unknown} input Time as given by the user or the model.
 * @param {Bar[]} points Visible bars (for keywords and date matching).
 * @param {string} [field='time'] Argument name used in error messages.
 * @returns {number} Epoch milliseconds.
 * @throws {Error} If the input is missing or can't be read as a time.
 */
export function resolveTimeInput(input, points, field = 'time') {
  if (input === undefined || input === null || input === '') throw new Error(`"${field}" is required.`);
  if (typeof input === 'number' && Number.isFinite(input)) return input < 1e11 ? input * 1000 : input;
  const raw = String(input).trim();
  const key = raw.toLowerCase();
  if (points.length) {
    if (['first', 'start', 'begin', 'beginning'].includes(key)) return points[0].t;
    if (['last', 'latest', 'now', 'end', 'current'].includes(key)) return points[points.length - 1].t;
    if (key === 'high' || key === 'highest') return extremeBar(points, 'h', 1).t;
    if (key === 'low' || key === 'lowest') return extremeBar(points, 'l', -1).t;
  }
  if (/^\d{9,13}$/.test(raw)) {
    const n = Number(raw);
    return n < 1e11 ? n * 1000 : n;
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const bar = points.find((p) => new Date(p.t).toISOString().slice(0, 10) === raw);
    return bar ? bar.t : Date.parse(`${raw}T14:30:00Z`);
  }
  const parsed = Date.parse(raw);
  if (Number.isNaN(parsed)) {
    throw new Error(
      `Couldn't read ${field} "${raw}". Use ISO 8601 such as 2026-11-24 or 2026-11-24T15:30Z, or one of: first, last, high, low.`,
    );
  }
  return parsed;
}

/**
 * Bar with the highest (direction 1) or lowest (direction -1) value of a field.
 * @param {Bar[]} points Non-empty.
 * @param {'h' | 'l'} field
 * @param {1 | -1} direction
 * @returns {Bar}
 */
function extremeBar(points, field, direction) {
  let best = points[0];
  for (const p of points) if (direction > 0 ? p[field] > best[field] : p[field] < best[field]) best = p;
  return best;
}

/**
 * Next free id: `o` followed by one more than the highest existing number.
 * @param {OverlaySpec[]} existing
 * @returns {string}
 */
function nextOverlayId(existing) {
  const max = existing.reduce((m, o) => Math.max(m, Number(String(o.id).replace(/\D/g, '')) || 0), 0);
  return `o${max + 1}`;
}

/**
 * The requested color if valid, otherwise the next palette color.
 * @param {unknown} requested
 * @param {OverlaySpec[]} existing
 * @returns {string}
 */
function pickColor(requested, existing) {
  if (isValidColor(requested)) return requested.trim();
  return OVERLAY_PALETTE[existing.length % OVERLAY_PALETTE.length];
}

/**
 * @param {*} style Requested style (any value; unknown ones give the fallback).
 * @param {LineStyle} fallback Used when `style` isn't a known line style.
 * @returns {LineStyle}
 */
function lineStyle(style, fallback) {
  return LINE_STYLES.includes(style) ? style : fallback;
}

/**
 * @param {*} value
 * @param {string} field Argument name for the error message.
 * @returns {number} `value`, once checked to be a finite number.
 * @throws {Error} If it isn't.
 */
function requireNumber(value, field) {
  if (!Number.isFinite(value)) throw new Error(`"${field}" must be a number.`);
  return value;
}

/**
 * Validate and normalize a new overlay. Throws with an actionable message on bad input (the
 * message is shown to the model, so it says how to fix the call).
 * @param {OverlayType} type
 * @param {Record<string, any>} params Tool arguments (snake_case, times in any format {@link resolveTimeInput} accepts).
 * @param {object} context
 * @param {Bar[]} context.points Visible bars.
 * @param {OverlaySpec[]} context.existing Overlays already on the symbol (for id and color).
 * @returns {OverlaySpec}
 * @throws {Error} On an unknown type or invalid parameters.
 */
export function createOverlaySpec(type, params, { points, existing }) {
  const id = nextOverlayId(existing);
  const color = pickColor(params.color, existing);
  const label = typeof params.label === 'string' ? params.label.trim().slice(0, 60) : '';

  switch (type) {
    case 'indicator': {
      const kind = String(params.kind ?? '').toLowerCase();
      if (!INDICATOR_KINDS.includes(kind)) {
        throw new Error(`Unknown indicator "${params.kind}". Use one of: ${INDICATOR_KINDS.join(', ')}.`);
      }
      const spec = { id, type, kind, color };
      if (kind === 'sma' || kind === 'ema' || kind === 'bollinger') {
        spec.period = clamp(Math.round(Number(params.period ?? 20) || 20), 2, 500);
      }
      if (kind === 'bollinger') spec.stdDev = clamp(Number(params.std_dev ?? 2) || 2, 0.5, 5);
      spec.label = label || INDICATOR_LABELS[kind](spec);
      return spec;
    }
    case 'price_line':
      return {
        id,
        type,
        price: requireNumber(params.price, 'price'),
        label,
        color,
        style: lineStyle(params.style, 'dashed'),
      };
    case 'price_zone': {
      const a = requireNumber(params.low, 'low');
      const b = requireNumber(params.high, 'high');
      return { id, type, low: Math.min(a, b), high: Math.max(a, b), label, color };
    }
    case 'time_zone': {
      const a = resolveTimeInput(params.start, points, 'start');
      const b = resolveTimeInput(params.end, points, 'end');
      return { id, type, start: Math.min(a, b), end: Math.max(a, b), label, color };
    }
    case 'marker':
      return {
        id,
        type,
        time: resolveTimeInput(params.time, points, 'time'),
        price: Number.isFinite(params.price) ? params.price : null,
        text: String(params.text ?? '').trim().slice(0, 60),
        position: params.position === 'below' ? 'below' : 'above',
        color,
      };
    case 'trendline': {
      const t1 = resolveTimeInput(params.start_time, points, 'start_time');
      const t2 = resolveTimeInput(params.end_time, points, 'end_time');
      const p1 = requireNumber(params.start_price, 'start_price');
      const p2 = requireNumber(params.end_price, 'end_price');
      const [first, second] = t1 <= t2 ? [[t1, p1], [t2, p2]] : [[t2, p2], [t1, p1]];
      return { id, type, t1: first[0], p1: first[1], t2: second[0], p2: second[1], extend: Boolean(params.extend), label, color };
    }
    case 'series': {
      const raw = Array.isArray(params.points) ? params.points : [];
      if (raw.length > 1000) throw new Error('plot_series accepts at most 1000 points.');
      const pts = raw
        .map((p, i) => ({ t: resolveTimeInput(p?.time, points, `points[${i}].time`), v: Number(p?.value) }))
        .filter((p) => Number.isFinite(p.v))
        .sort((a, b) => a.t - b.t);
      if (pts.length < 2) throw new Error('plot_series needs at least 2 points, each with a time and a numeric value.');
      return { id, type, label: label || 'Custom series', points: pts, color, style: lineStyle(params.style, 'solid') };
    }
    default:
      throw new Error(`Unknown overlay type "${type}".`);
  }
}

/**
 * Convert specs into drawing primitives for the visible bars. Bad specs are skipped, not fatal.
 * @param {OverlaySpec[]} specs
 * @param {Bar[]} points Visible bars.
 * @param {TimeIndex} timeIndex Maps spec times to bar indexes.
 * @param {Bar[]} [daily=[]] Daily bars, oldest first, that `daily_sma` overlays average over (they
 *   can reach back further than the visible bars). Without them those overlays draw nothing.
 * @param {Map<string, Array<{ t: number, v: number }>>} [macro=new Map()] Economic series by source,
 *   for `macro_series` overlays. Without its series such an overlay draws nothing.
 * @returns {ResolvedOverlay[]}
 */
export function resolveOverlays(specs, points, timeIndex, daily = [], macro = new Map()) {
  if (!points.length) return [];
  const closes = points.map((p) => p.c);
  const resolved = [];
  for (const spec of specs) {
    try {
      let primitive;
      if (spec.type === 'daily_sma') {
        primitive = {
          id: spec.id,
          color: spec.color,
          label: spec.label,
          kind: 'line',
          values: dailyAverageAt(points, daily, spec.period),
          opacity: DAILY_SMA_OPACITY,
          width: DAILY_SMA_WIDTH,
        };
      } else if (spec.type === 'macro_series') {
        const series = macro.get(spec.source);
        if (!series?.length) continue;
        const rawValues = shiftedSeriesAt(points, series, (spec.offsetDays ?? 0) * DAY_MS);
        primitive = {
          id: spec.id,
          color: spec.color,
          label: spec.label,
          kind: 'line',
          values: fitToRange(rawValues, closes),
          rawValues,
          width: MACRO_WIDTH,
        };
      } else if (spec.type === 'weekly_ma') {
        const values = sampleDaily(points, daily, weeklyAverageByDay(daily, spec.average, spec.period));
        primitive = [{ id: spec.id, color: spec.color, label: spec.label, kind: 'line', values, width: WEEKLY_MA_WIDTH }];
        if (spec.fill) {
          const other = sampleDaily(points, daily, weeklyAverageByDay(daily, spec.fill.average, spec.fill.period));
          primitive.push({ id: `${spec.id}:fill`, kind: 'fill', color: spec.fill.color, upper: values, lower: other, opacity: spec.fill.opacity });
        }
      } else if (spec.type === 'std_dev_channel') {
        primitive = stdDevChannel(spec, points, daily);
      } else {
        primitive = resolveOne(spec, points, closes, timeIndex);
      }
      if (Array.isArray(primitive)) resolved.push(...primitive);
      else if (primitive) resolved.push(primitive);
    } catch (error) {
      console.warn('[overlays] Could not resolve overlay', spec, error);
    }
  }
  return resolved;
}

/**
 * Standard deviation channel: a least-squares line through the last `spec.days` of daily closes
 * (against time, so it's straight in time), plus parallel lines every half standard deviation of the
 * closes around it, out to the widest level. Whole levels are solid with their value printed at each
 * end; the half steps are dashed. The lines start at the first bar of the period and run to the
 * newest bar on screen.
 *
 * The lines only widen the y axis when the chart shows the whole period (e.g. not a 1Y channel on a
 * 1D chart), so they don't squash a short chart.
 * @param {OverlaySpec} spec A `std_dev_channel` spec.
 * @param {Bar[]} points Visible bars, oldest first.
 * @param {Bar[]} daily Daily bars, oldest first.
 * @returns {ResolvedOverlay[]} The trend line first (id `spec.id`, so the legend shows its value),
 *   then the other lines; empty without at least two daily closes in the period.
 */
function stdDevChannel(spec, points, daily) {
  if (!daily.length) return [];
  const end = daily[daily.length - 1].t;
  const start = end - spec.days * DAY_MS;
  const window = daily.filter((d) => d.t >= start && Number.isFinite(d.c));
  if (window.length < 2) return [];

  // Fit close = a + b·x with x in days since the period's first close.
  const t0 = window[0].t;
  const xs = window.map((d) => (d.t - t0) / DAY_MS);
  const n = xs.length;
  const meanX = xs.reduce((s, x) => s + x, 0) / n;
  const meanY = window.reduce((s, d) => s + d.c, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (let k = 0; k < n; k++) {
    sxy += (xs[k] - meanX) * (window[k].c - meanY);
    sxx += (xs[k] - meanX) ** 2;
  }
  const slope = sxx ? sxy / sxx : 0;
  const intercept = meanY - slope * meanX;
  let squares = 0;
  for (let k = 0; k < n; k++) squares += (window[k].c - (intercept + slope * xs[k])) ** 2;
  const sd = Math.sqrt(squares / n);

  // Weekly and monthly bars are stamped at their start, so let the bar holding t0 count.
  const barSpan = points.length > 1 ? points[1].t - points[0].t : 0;
  const trend = points.map((p) => (p.t + barSpan > t0 ? intercept + (slope * (p.t - t0)) / DAY_MS : null));
  const fit = points[0].t <= t0 + 7 * DAY_MS;

  const levels = [...spec.levels].sort((a, b) => a.sigma - b.sigma);
  const widest = levels[levels.length - 1]?.sigma ?? 0;
  const solid = new Map(levels.map((level) => [level.sigma, level.color]));
  const lines = [];
  for (let step = -widest * 2; step <= widest * 2; step++) {
    const sigma = step / 2;
    const color = solid.get(Math.abs(sigma));
    const isTrend = sigma === 0;
    if (!color && Number.isInteger(sigma)) continue; // a whole level that isn't configured
    lines.push({
      id: isTrend ? spec.id : `${spec.id}:${sigma}`,
      kind: 'line',
      color: color ?? spec.halfColor,
      label: isTrend ? spec.label : undefined,
      values: trend.map((v) => (v == null ? null : v + sigma * sd)),
      dash: color ? [] : DASH_PATTERNS.dashed,
      opacity: color ? 0.9 : 0.55,
      width: isTrend ? 1.4 : color ? 1.2 : 1,
      endLabels: Boolean(color),
      fit,
    });
  }
  // The trend first so `overlayValuesAt` and the legend find it by the spec's id.
  return lines.sort((a, b) => (a.id === spec.id ? -1 : b.id === spec.id ? 1 : 0));
}

/**
 * A moving average of daily closes, sampled at each visible bar: every bar gets the average as of
 * the last daily close before the next bar starts. So intraday bars show that day's average, and a
 * weekly or monthly bar shows the average at the end of its week or month.
 * @param {Bar[]} points Visible bars, oldest first.
 * @param {Bar[]} daily Daily bars, oldest first.
 * @param {number} period Trading days averaged.
 * @returns {(number | null)[]} One value per visible bar; null where there isn't enough history.
 */
function dailyAverageAt(points, daily, period) {
  return sampleDaily(points, daily, sma(daily.map((d) => d.c), period));
}

/**
 * Sample a per-daily-bar series at each visible bar: every bar gets the value as of the last daily
 * bar before the next bar starts (see {@link dailyAverageAt}).
 * @param {Bar[]} points Visible bars, oldest first.
 * @param {Bar[]} daily Daily bars, oldest first.
 * @param {(number | null)[]} values One value per daily bar.
 * @returns {(number | null)[]} One value per visible bar.
 */
function sampleDaily(points, daily, values) {
  const out = new Array(points.length).fill(null);
  let j = -1; // last daily bar at or before the current cutoff
  for (let i = 0; i < points.length; i++) {
    const cutoff = i + 1 < points.length ? points[i + 1].t - 1 : Infinity;
    while (j + 1 < daily.length && daily[j + 1].t <= cutoff) j++;
    if (j >= 0) out[i] = values[j] ?? null;
  }
  return out;
}

/** Index of the Monday-to-Sunday UTC week a time falls in (1970-01-01 was a Thursday). */
const weekOf = (t) => Math.floor((Math.floor(t / DAY_MS) + 3) / 7);

/**
 * A moving average of weekly closes, as of each daily bar, the way TradingView draws a weekly
 * average on a daily chart: completed weeks count with their last close, and the current week with
 * the close of that day (so the line moves within the week). The EMA starts from the SMA of its
 * first `period` weeks.
 * @param {Bar[]} daily Daily bars, oldest first.
 * @param {'sma' | 'ema'} average
 * @param {number} period Length in weeks.
 * @returns {(number | null)[]} One value per daily bar; null until there are `period` weeks.
 */
export function weeklyAverageByDay(daily, average, period) {
  const out = new Array(daily.length).fill(null);
  const closed = []; // closes of completed weeks
  const k = 2 / (period + 1);
  let emaClosed = null; // EMA through the completed weeks
  let week = null;
  let weekClose = null;
  for (let j = 0; j < daily.length; j++) {
    const close = daily[j].c;
    if (!Number.isFinite(close)) continue;
    const w = weekOf(daily[j].t);
    if (week !== null && w !== week) {
      closed.push(weekClose);
      if (average === 'ema') {
        if (closed.length === period) emaClosed = mean(closed.slice(-period));
        else if (closed.length > period) emaClosed = weekClose * k + emaClosed * (1 - k);
      }
    }
    week = w;
    weekClose = close;
    if (closed.length + 1 < period) continue;
    if (average === 'ema' && emaClosed !== null) out[j] = close * k + emaClosed * (1 - k);
    else out[j] = (closed.slice(-(period - 1)).reduce((s, v) => s + v, 0) + close) / period; // SMA, or the EMA's seed
  }
  return out;
}

/** @param {number[]} values @returns {number} */
const mean = (values) => values.reduce((s, v) => s + v, 0) / values.length;

/**
 * An economic series shifted `offsetMs` later, sampled at each visible bar like
 * {@link dailyAverageAt}: each bar gets the last observation before the next bar starts, so a daily
 * chart shows every day's value and a weekly or monthly bar shows the value at its end. The last
 * bar takes the value as of now (not the shifted series' future end).
 * @param {Bar[]} points Visible bars, oldest first.
 * @param {Array<{ t: number, v: number }>} series Oldest first.
 * @param {number} offsetMs How far to shift the series forward in time.
 * @returns {(number | null)[]} One value per visible bar; null before the shifted series starts.
 */
function shiftedSeriesAt(points, series, offsetMs) {
  const out = new Array(points.length).fill(null);
  let j = -1; // last observation at or before the current cutoff, once shifted
  for (let i = 0; i < points.length; i++) {
    // Up to the end of the day before the next bar (the series is stamped at UTC midnight), but at
    // least the bar's own time, so intraday bars still see their own day.
    const cutoff = i + 1 < points.length ? Math.max(points[i].t, startOfUtcDay(points[i + 1].t) - 1) : Math.max(points[i].t, Date.now());
    while (j + 1 < series.length && series[j + 1].t + offsetMs <= cutoff) j++;
    if (j >= 0) out[i] = series[j].v;
  }
  return out;
}

/**
 * Linearly map values onto the price range of the visible closes, so a series in other units
 * (e.g. trillions of dollars) can share the price axis: its low lines up with the lowest close and
 * its high with the highest. A series that's flat on screen is drawn through the middle.
 *
 * With `from`/`to`, only the bars in that index window decide the fit (every value is still
 * mapped), so a zoomed-in chart can rescale the series to what's on screen. When the window holds
 * none of the series' values, the whole series decides.
 * @param {(number | null)[]} values One per bar.
 * @param {number[]} closes
 * @param {number} [from=0] First bar index of the window.
 * @param {number} [to=closes.length - 1] Last bar index of the window.
 * @returns {(number | null)[]}
 */
export function fitToRange(values, closes, from = 0, to = closes.length - 1) {
  const i0 = Math.max(0, Math.floor(from));
  const i1 = Math.min(closes.length - 1, values.length - 1, Math.ceil(to));
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = i0; i <= i1; i++) {
    const v = values[i];
    if (v == null) continue;
    lo = Math.min(lo, v);
    hi = Math.max(hi, v);
  }
  if (!Number.isFinite(lo)) {
    const whole = i0 <= 0 && i1 >= values.length - 1;
    return whole ? values : fitToRange(values, closes);
  }
  let priceLo = Infinity;
  let priceHi = -Infinity;
  for (let i = i0; i <= i1; i++) {
    priceLo = Math.min(priceLo, closes[i]);
    priceHi = Math.max(priceHi, closes[i]);
  }
  const flat = hi - lo <= Math.abs(hi) * 1e-6;
  return values.map((v) => {
    if (v == null) return null;
    if (flat) return (priceLo + priceHi) / 2;
    return priceLo + ((v - lo) / (hi - lo)) * (priceHi - priceLo);
  });
}

/**
 * @param {OverlaySpec} spec
 * @param {Bar[]} points
 * @param {number[]} closes Closes of `points`.
 * @param {TimeIndex} ti
 * @returns {ResolvedOverlay | null} Null when the overlay has nothing to draw on these bars.
 */
function resolveOne(spec, points, closes, ti) {
  const base = { id: spec.id, color: spec.color, label: spec.label };
  switch (spec.type) {
    case 'indicator':
      switch (spec.kind) {
        case 'sma':
          return { ...base, kind: 'line', values: sma(closes, spec.period) };
        case 'ema':
          return { ...base, kind: 'line', values: ema(closes, spec.period) };
        case 'vwap':
          return { ...base, kind: 'line', values: vwap(points) };
        case 'linear_regression':
          return { ...base, kind: 'line', values: linearRegression(closes).line, dash: DASH_PATTERNS.dashed };
        case 'bollinger': {
          const bands = bollinger(closes, spec.period, spec.stdDev);
          return { ...base, kind: 'band', upper: bands.upper, lower: bands.lower, middle: bands.middle };
        }
        default:
          return null;
      }
    case 'price_line':
      return { ...base, kind: 'hline', price: spec.price, dash: DASH_PATTERNS[spec.style] ?? DASH_PATTERNS.dashed };
    case 'price_zone':
      return { ...base, kind: 'hzone', low: spec.low, high: spec.high };
    case 'time_zone':
      return { ...base, kind: 'vzone', i0: ti.toIndex(spec.start), i1: ti.toIndex(spec.end) };
    case 'marker': {
      if (!ti.contains(spec.time)) return null; // not on this timeframe
      const i = ti.nearestIndex(spec.time);
      return { ...base, kind: 'marker', i, price: spec.price ?? points[i].c, text: spec.text, position: spec.position };
    }
    case 'trendline':
      return {
        ...base,
        kind: 'segment',
        i0: ti.toIndex(spec.t1),
        p0: spec.p1,
        i1: ti.toIndex(spec.t2),
        p1: spec.p2,
        extend: spec.extend,
      };
    case 'series':
      return {
        ...base,
        kind: 'path',
        pts: spec.points.map((p) => ({ i: ti.toIndex(p.t), v: p.v })),
        dash: DASH_PATTERNS[spec.style] ?? [],
      };
    default:
      return null;
  }
}

/**
 * Every price an overlay occupies (used to fit the y axis). Vertical zones yield nothing.
 * @param {ResolvedOverlay[]} resolved
 * @param {{ from: number, to: number }} [window] Only prices drawn between these (fractional) bar
 *   indexes; horizontal lines and zones always count. Omit for everything.
 * @returns {Generator<number>}
 */
export function* overlayPrices(resolved, window) {
  const from = window?.from ?? -Infinity;
  const to = window?.to ?? Infinity;
  const inWindow = (i) => i >= from && i <= to;
  function* perBar(values) {
    const i0 = Math.max(0, Math.ceil(from));
    const i1 = Math.min(values.length - 1, Math.floor(to));
    for (let i = i0; i <= i1; i++) if (values[i] != null) yield values[i];
  }
  for (const o of resolved) {
    if (o.fit === false) continue;
    switch (o.kind) {
      case 'line':
        yield* perBar(o.values);
        break;
      case 'band':
        yield* perBar(o.upper);
        yield* perBar(o.lower);
        break;
      case 'hline':
        yield o.price;
        break;
      case 'hzone':
        yield o.low;
        yield o.high;
        break;
      case 'marker':
        if (inWindow(o.i)) yield o.price;
        break;
      case 'segment':
        if (inWindow(o.i0)) yield o.p0;
        if (inWindow(o.i1)) yield o.p1;
        break;
      case 'path':
        for (const p of o.pts) if (inWindow(p.i)) yield p.v;
        break;
      default:
        break;
    }
  }
}

/** @type {(t: number) => string} Minute-precision ISO 8601, e.g. `2026-11-27T15:30Z`. */
const iso = (t) => `${new Date(t).toISOString().slice(0, 16)}Z`;

/**
 * Compact, model-friendly description of a spec: snake_case keys matching the tool arguments,
 * ISO times, rounded prices, and no undefined fields.
 * @param {OverlaySpec} spec
 * @returns {Record<string, unknown>}
 */
export function describeOverlay(spec) {
  const d = { id: spec.id, type: spec.type, label: spec.label || undefined, color: spec.color };
  switch (spec.type) {
    case 'indicator':
      Object.assign(d, { kind: spec.kind, period: spec.period, std_dev: spec.stdDev });
      break;
    case 'price_line':
      Object.assign(d, { price: roundPrice(spec.price), style: spec.style });
      break;
    case 'price_zone':
      Object.assign(d, { low: roundPrice(spec.low), high: roundPrice(spec.high) });
      break;
    case 'time_zone':
      Object.assign(d, { start: iso(spec.start), end: iso(spec.end) });
      break;
    case 'marker':
      Object.assign(d, { time: iso(spec.time), text: spec.text, price: spec.price == null ? undefined : roundPrice(spec.price) });
      break;
    case 'trendline':
      Object.assign(d, {
        start_time: iso(spec.t1),
        start_price: roundPrice(spec.p1),
        end_time: iso(spec.t2),
        end_price: roundPrice(spec.p2),
        extend: spec.extend,
      });
      break;
    case 'series':
      Object.assign(d, { points: spec.points.length, from: iso(spec.points[0].t), to: iso(spec.points.at(-1).t) });
      break;
    default:
      break;
  }
  return JSON.parse(JSON.stringify(d)); // drop undefined fields
}

/**
 * Human-readable title used in the legend and in tool results, e.g. "Resistance ($359.18)".
 * @param {OverlaySpec} spec
 * @returns {string}
 */
export function overlayTitle(spec) {
  switch (spec.type) {
    case 'indicator':
    case 'daily_sma':
    case 'weekly_ma':
    case 'macro_series':
    case 'std_dev_channel':
      return spec.label;
    case 'price_line':
      return spec.label ? `${spec.label} (${formatPrice(spec.price)})` : `Line at ${formatPrice(spec.price)}`;
    case 'price_zone':
      return `${spec.label || 'Zone'} (${formatPrice(spec.low)}–${formatPrice(spec.high)})`;
    case 'time_zone':
      return spec.label || 'Highlighted period';
    case 'marker':
      return spec.text ? `Marker “${spec.text}”` : 'Marker';
    case 'trendline':
      return spec.label || 'Trend line';
    case 'series':
      return spec.label || 'Custom series';
    default:
      return spec.type;
  }
}

/**
 * Overlays for the indicators switched on in the Indicators panel: one locked `daily_sma` line per
 * moving average, one `macro_series` line per economic series, or one `std_dev_channel`. Ids start
 * with `ind-`, so they never clash with user or AI overlays (`o1`, `o2`…).
 * @param {string[]} activeIds Ids of the indicator presets that are on.
 * @param {Record<string, { period?: string }>} [settings] The store's `indicatorSettings` (chosen periods and offsets).
 * @returns {OverlaySpec[]}
 */
export function indicatorOverlaySpecs(activeIds, settings = {}) {
  return INDICATOR_PRESETS.filter((preset) => activeIds.includes(preset.id)).flatMap((preset) => {
    if (preset.type === 'rsi_pane') return []; // drawn in its own panel, not on the price
    if (preset.type === 'std_dev_channel') {
      const period = indicatorPeriod(preset, settings);
      return [
        {
          id: `ind-${preset.id}`,
          type: 'std_dev_channel',
          days: period.days,
          levels: preset.lines.map(({ sigma, color }) => ({ sigma, color })),
          halfColor: preset.halfColor,
          color: preset.lines[0].color,
          label: `Std Dev Channel (${period.label})`,
          locked: true,
        },
      ];
    }
    if (preset.type === 'weekly_band') {
      // One spec per line (so the legend shows both values); the first also shades the band.
      const [first, second] = preset.lines;
      return preset.lines.map(({ average, period, label, color }, i) => ({
        id: `ind-${preset.id}-${average}${period}`,
        type: 'weekly_ma',
        average,
        period,
        color,
        label,
        locked: true,
        fill: i === 0 && second ? { average: second.average, period: second.period, color: preset.fillColor ?? first.color, opacity: 0.3 } : undefined,
      }));
    }
    if (preset.type === 'macro_series') {
      const offset = indicatorPeriod(preset, settings);
      return preset.lines.map(({ label, color }) => ({
        id: `ind-${preset.id}`,
        type: 'macro_series',
        source: preset.source,
        offsetDays: offset?.days ?? 0,
        valueFormat: 'usd_compact',
        color,
        label: offset && offset.days ? `${label} (${offset.label})` : label,
        locked: true,
      }));
    }
    return preset.lines.map(({ period, color }) => ({
      id: `ind-${preset.id}-${period}`,
      type: 'daily_sma',
      period,
      color,
      label: `${period}D MA`,
      locked: true,
    }));
  });
}
