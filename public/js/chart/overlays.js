import { OVERLAY_PALETTE } from '../config.js';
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

export const INDICATOR_KINDS = ['sma', 'ema', 'bollinger', 'vwap', 'linear_regression'];
export const LINE_STYLES = ['solid', 'dashed', 'dotted'];
export const DASH_PATTERNS = { solid: [], dashed: [6, 4], dotted: [1.5, 3.5] };

const INDICATOR_LABELS = {
  sma: (s) => `SMA ${s.period}`,
  ema: (s) => `EMA ${s.period}`,
  bollinger: (s) => `BB ${s.period}, ${s.stdDev}`,
  vwap: () => 'VWAP',
  linear_regression: () => 'Trend',
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Accepts ISO 8601 strings, plain dates (matched to the bar on that date), epoch seconds/ms, or the
 * keywords first | last | high | low.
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

function extremeBar(points, field, direction) {
  let best = points[0];
  for (const p of points) if (direction > 0 ? p[field] > best[field] : p[field] < best[field]) best = p;
  return best;
}

function nextOverlayId(existing) {
  const max = existing.reduce((m, o) => Math.max(m, Number(String(o.id).replace(/\D/g, '')) || 0), 0);
  return `o${max + 1}`;
}

function pickColor(requested, existing) {
  if (isValidColor(requested)) return requested.trim();
  return OVERLAY_PALETTE[existing.length % OVERLAY_PALETTE.length];
}

function lineStyle(style, fallback) {
  return LINE_STYLES.includes(style) ? style : fallback;
}

function requireNumber(value, field) {
  if (!Number.isFinite(value)) throw new Error(`"${field}" must be a number.`);
  return value;
}

/** Validate and normalize a new overlay. Throws with an actionable message on bad input. */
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

/** Convert specs into drawing primitives for the visible bars. Bad specs are skipped, not fatal. */
export function resolveOverlays(specs, points, timeIndex) {
  if (!points.length) return [];
  const closes = points.map((p) => p.c);
  const resolved = [];
  for (const spec of specs) {
    try {
      const primitive = resolveOne(spec, points, closes, timeIndex);
      if (primitive) resolved.push(primitive);
    } catch (error) {
      console.warn('[overlays] Could not resolve overlay', spec, error);
    }
  }
  return resolved;
}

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

/** Every price an overlay occupies (used to fit the y axis). */
export function* overlayPrices(resolved) {
  for (const o of resolved) {
    switch (o.kind) {
      case 'line':
        for (const v of o.values) if (v != null) yield v;
        break;
      case 'band':
        for (const v of o.upper) if (v != null) yield v;
        for (const v of o.lower) if (v != null) yield v;
        break;
      case 'hline':
        yield o.price;
        break;
      case 'hzone':
        yield o.low;
        yield o.high;
        break;
      case 'marker':
        yield o.price;
        break;
      case 'segment':
        yield o.p0;
        yield o.p1;
        break;
      case 'path':
        for (const p of o.pts) yield p.v;
        break;
      default:
        break;
    }
  }
}

const iso = (t) => `${new Date(t).toISOString().slice(0, 16)}Z`;

/** Compact, model-friendly description of a spec. */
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

/** Human-readable title used in the legend and in tool results. */
export function overlayTitle(spec) {
  switch (spec.type) {
    case 'indicator':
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
