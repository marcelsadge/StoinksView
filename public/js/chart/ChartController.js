import { CHART_TYPES, TIMEFRAME_IDS, getTimeframe } from '../config.js';
import { getTicker } from '../data/tickers.js';
import { downsample, summarizeSeries } from '../services/marketData/seriesUtils.js';
import { roundPrice, roundTo } from '../utils/format.js';
import { toIsoForModel } from '../utils/time.js';
import { createOverlaySpec, describeOverlay, overlayTitle } from './overlays.js';
import { TimeIndex } from './scales.js';

const SYMBOL_PATTERN = /^[A-Z0-9.\-^=]{1,12}$/;
const OPTION_KEYS = { show_volume: 'showVolume', show_previous_close: 'showPreviousClose', show_grid: 'showGrid' };

/**
 * The one place that changes what the chart shows. UI controls and the AI tools both call these
 * methods; they update the store, and the stock page re-renders from the store. Every method returns
 * a plain, JSON-friendly result (with a human `message`) that can be handed straight back to a model.
 */
export class ChartController {
  constructor({ store, marketData, router }) {
    this.store = store;
    this.marketData = marketData;
    this.router = router;
  }

  get symbol() {
    const route = this.store.get('route');
    return route?.name === 'stock' ? route.symbol : null;
  }

  get timeframe() {
    return this.store.get('timeframe');
  }

  get chartType() {
    return this.store.get('chartType');
  }

  get chartOptions() {
    return this.store.get('chartOptions');
  }

  overlaysFor(symbol = this.symbol) {
    return (symbol && this.store.get('overlays')[symbol]) || [];
  }

  // ---- reading -------------------------------------------------------------------------------

  async describe() {
    const symbol = this.symbol;
    const tf = getTimeframe(this.timeframe);
    const options = this.chartOptions;
    const base = {
      page: symbol ? 'stock' : 'home',
      symbol,
      timeframe: tf.id,
      bars: tf.barLabel,
      chart_type: this.chartType,
      options: {
        show_volume: options.showVolume,
        show_previous_close: options.showPreviousClose,
        show_grid: options.showGrid,
      },
    };
    if (!symbol) {
      return { ...base, note: 'No stock chart is open (the user is on the portfolio page). Use set_symbol to open one.' };
    }

    const overlays = this.overlaysFor(symbol).map(describeOverlay);
    let series;
    try {
      series = await this.#series();
    } catch (error) {
      return { ...base, overlays, error: `Price data unavailable: ${error.message}` };
    }
    const s = summarizeSeries(series);
    const iso = (t) => toIsoForModel(t, tf.intraday);
    return {
      ...base,
      name: getTicker(symbol).unknown ? series.name : getTicker(symbol).legalName,
      currency: series.currency ?? 'USD',
      data_source: series.source,
      bar_count: s?.count ?? 0,
      ...(s && {
        range: { from: iso(s.first.t), to: iso(s.last.t) },
        last_price: roundPrice(s.last.c),
        reference_price: roundPrice(s.reference),
        reference: tf.id === '1D' ? 'previous close' : 'close before the range',
        change: roundPrice(s.change),
        change_percent: roundTo(s.changePct, 2),
        high: { price: roundPrice(s.high.h), time: iso(s.high.t) },
        low: { price: roundPrice(s.low.l), time: iso(s.low.t) },
      }),
      overlays,
    };
  }

  /** Compact text version of describe() for the system prompt. */
  async describeForPrompt() {
    const d = await this.describe();
    if (!d.symbol) {
      return `- Page: portfolio home, no stock chart open (use set_symbol to open one)\n- Timeframe: ${d.timeframe}`;
    }
    const onOff = (flag) => (flag ? 'on' : 'off');
    const lines = [
      `- Symbol: ${d.symbol}${d.name ? ` (${d.name})` : ''} — ${d.data_source === 'simulated' ? 'simulated demo prices' : 'real market prices from Yahoo Finance, updated in real time'}`,
      `- Timeframe: ${d.timeframe} (${d.bars})${d.range ? `, ${d.bar_count} bars from ${d.range.from} to ${d.range.to}` : ''}`,
      `- Chart type: ${d.chart_type}; volume ${onOff(d.options.show_volume)}; grid ${onOff(d.options.show_grid)}; previous close line ${onOff(d.options.show_previous_close)}`,
    ];
    if (d.error) lines.push(`- ${d.error}`);
    if (d.last_price != null) {
      const sign = d.change >= 0 ? '+' : '';
      lines.push(
        `- Last price ${d.last_price} ${d.currency}; change ${sign}${d.change} (${sign}${d.change_percent}%) vs ${d.reference} ${d.reference_price}`,
        `- Range high ${d.high.price} at ${d.high.time}; low ${d.low.price} at ${d.low.time}`,
      );
    }
    lines.push(
      d.overlays?.length
        ? `- Overlays: ${d.overlays.map((o) => `${o.id} = ${o.label ?? o.type} (${o.type})`).join('; ')}`
        : '- Overlays: none',
    );
    return lines.join('\n');
  }

  async getPriceData(maxPoints = 60) {
    const symbol = this.#requireSymbol();
    const tf = getTimeframe(this.timeframe);
    const series = await this.#series();
    const limit = Math.max(10, Math.min(300, Math.round(Number(maxPoints) || 60)));
    const rows = downsample(series.points, limit);
    const iso = (t) => toIsoForModel(t, tf.intraday);
    return {
      symbol,
      timeframe: tf.id,
      bars: tf.barLabel,
      total_bars: series.points.length,
      returned: rows.length,
      downsampled: rows.length < series.points.length,
      reference_price: roundPrice(series.previousClose),
      columns: ['time', 'open', 'high', 'low', 'close', 'volume'],
      rows: rows.map((p) => [iso(p.t), roundPrice(p.o), roundPrice(p.h), roundPrice(p.l), roundPrice(p.c), Math.round(p.v || 0)]),
    };
  }

  // ---- navigation & display ------------------------------------------------------------------

  async setSymbol(input) {
    const symbol = String(input ?? '').trim().replace(/^\$/, '').toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol)) throw new Error(`"${input}" doesn't look like a ticker symbol.`);
    const series = await this.marketData.getSeries(symbol, this.timeframe); // fails fast for unknown symbols
    this.router.toStock(symbol);
    const s = summarizeSeries(series);
    return {
      symbol,
      name: series.name,
      timeframe: this.timeframe,
      last_price: roundPrice(s?.last.c),
      change_percent: roundTo(s?.changePct ?? 0, 2),
      message: `Opened ${symbol}.`,
    };
  }

  async setTimeframe(id) {
    const timeframe = TIMEFRAME_IDS.find((t) => t.toLowerCase() === String(id).trim().toLowerCase());
    if (!timeframe) throw new Error(`Unknown timeframe "${id}". Use one of: ${TIMEFRAME_IDS.join(', ')}.`);
    this.store.set({ timeframe });
    if (!this.symbol) return { timeframe, message: `Timeframe set to ${timeframe}.` };
    const s = summarizeSeries(await this.#series());
    return {
      timeframe,
      bars: getTimeframe(timeframe).barLabel,
      bar_count: s?.count ?? 0,
      change_percent: roundTo(s?.changePct ?? 0, 2),
      message: `Switched ${this.symbol} to ${timeframe}.`,
    };
  }

  setChartType(type) {
    const chartType = CHART_TYPES.find((t) => t === String(type).trim().toLowerCase());
    if (!chartType) throw new Error(`Unknown chart type "${type}". Use one of: ${CHART_TYPES.join(', ')}.`);
    this.store.set({ chartType });
    return { chart_type: chartType, message: `Chart type set to ${chartType}.` };
  }

  setChartOptions(options) {
    const patch = {};
    for (const [key, prop] of Object.entries(OPTION_KEYS)) {
      if (typeof options[key] === 'boolean') patch[prop] = options[key];
    }
    if (!Object.keys(patch).length) throw new Error(`Pass at least one of: ${Object.keys(OPTION_KEYS).join(', ')}.`);
    this.store.set({ chartOptions: { ...this.chartOptions, ...patch } });
    const summary = Object.entries(patch)
      .map(([prop, value]) => `${prop.replace(/^show/, '').replace(/([A-Z])/g, ' $1').trim().toLowerCase()} ${value ? 'on' : 'off'}`)
      .join(', ');
    return { options: this.chartOptions, message: `Updated chart options: ${summary}.` };
  }

  // ---- overlays ------------------------------------------------------------------------------

  async addOverlay(type, params) {
    const symbol = this.#requireSymbol();
    const series = await this.#series();
    const existing = this.overlaysFor(symbol);
    const spec = createOverlaySpec(type, params, { points: series.points, existing });
    this.store.update('overlays', (all) => ({ ...all, [symbol]: [...(all[symbol] ?? []), spec] }));

    const result = { id: spec.id, overlay: describeOverlay(spec), message: `Added ${overlayTitle(spec)} to ${symbol} (id ${spec.id}).` };
    const warnings = overlayWarnings(spec, series, this.timeframe);
    if (warnings.length) result.warnings = warnings;
    return result;
  }

  removeOverlay(id) {
    const symbol = this.#requireSymbol();
    const overlays = this.overlaysFor(symbol);
    const target = overlays.find((o) => o.id === String(id).trim());
    if (!target) {
      const known = overlays.map((o) => `${o.id} (${overlayTitle(o)})`).join(', ') || 'none';
      throw new Error(`No overlay with id "${id}" on ${symbol}. Current overlays: ${known}.`);
    }
    this.store.update('overlays', (all) => ({ ...all, [symbol]: overlays.filter((o) => o !== target) }));
    return { removed: target.id, message: `Removed ${overlayTitle(target)} from ${symbol}.` };
  }

  clearOverlays() {
    const symbol = this.#requireSymbol();
    const count = this.overlaysFor(symbol).length;
    this.store.update('overlays', (all) => ({ ...all, [symbol]: [] }));
    return { removed: count, message: count ? `Removed ${count} overlay${count === 1 ? '' : 's'} from ${symbol}.` : `${symbol} had no overlays.` };
  }

  // ---- helpers -------------------------------------------------------------------------------

  #requireSymbol() {
    const symbol = this.symbol;
    if (!symbol) throw new Error('No stock chart is open. Call set_symbol to open a ticker first.');
    return symbol;
  }

  #series() {
    return this.marketData.getSeries(this.#requireSymbol(), this.timeframe);
  }
}

/** Hints returned to the model so it can self-correct (e.g. a 200-bar SMA on a 78-bar chart). */
function overlayWarnings(spec, series, timeframe) {
  const warnings = [];
  const points = series.points;
  const count = points.length;
  if (spec.type === 'indicator' && spec.period && spec.period >= count) {
    warnings.push(
      `Only ${count} bars are visible on ${timeframe}, so a ${spec.period}-bar ${spec.kind.toUpperCase()} has no values yet. Try a longer timeframe (e.g. 1Y) or a shorter period.`,
    );
  }
  const index = new TimeIndex(points);
  const outside = (t) => !index.contains(t, 1);
  if (spec.type === 'marker' && outside(spec.time)) {
    warnings.push(`That time is outside the current ${timeframe} range, so the marker will only appear on timeframes that include it.`);
  }
  if (spec.type === 'time_zone' && outside(spec.start) && outside(spec.end) && !(spec.start < points[0]?.t && spec.end > points.at(-1)?.t)) {
    warnings.push(`That period is outside the current ${timeframe} range.`);
  }
  const prices = [];
  if (spec.type === 'price_line') prices.push(spec.price);
  if (spec.type === 'price_zone') prices.push(spec.low, spec.high);
  if (prices.length && count) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) {
      lo = Math.min(lo, p.l);
      hi = Math.max(hi, p.h);
    }
    const span = hi - lo || hi * 0.01;
    if (prices.every((v) => v < lo - span || v > hi + span)) {
      warnings.push(`That price is far outside the visible range (${roundPrice(lo)}–${roundPrice(hi)}), so it may be off-screen.`);
    }
  }
  return warnings;
}
