import { EventEmitter } from '../core/EventEmitter.js';
import { LinearScale, TimeIndex, niceTicks } from './scales.js';
import { overlayPrices, resolveOverlays } from './overlays.js';
import { drawAreaSeries, drawCandles, drawLineSeries } from './renderers/priceRenderer.js';
import { drawOverlayBackground, drawOverlayForeground } from './renderers/overlayRenderer.js';
import {
  drawCrosshair,
  drawGrid,
  drawMessage,
  drawReferenceLine,
  drawTimeAxis,
  drawVolume,
} from './renderers/guidesRenderer.js';

/** @typedef {import('../services/marketData/seriesUtils.js').Bar} Bar */
/** @typedef {import('./overlays.js').OverlaySpec} OverlaySpec */
/** @typedef {import('./overlays.js').ResolvedOverlay} ResolvedOverlay */
/** @typedef {import('../config.js').ChartType} ChartType */

/**
 * Chart colors and font, read from CSS custom properties with {@link FALLBACK_THEME} as defaults.
 * @typedef {object} ChartTheme
 * @property {string} up Line color when the price is up.
 * @property {string} down Line color when the price is down.
 * @property {string} reference Previous-close line.
 * @property {string} crosshair
 * @property {string} grid
 * @property {string} text Axis labels and messages.
 * @property {string} background
 * @property {string} font CSS font family.
 */

/**
 * A rectangle in CSS pixels.
 * @typedef {object} Rect
 * @property {number} left
 * @property {number} right
 * @property {number} top
 * @property {number} bottom
 * @property {number} [width]
 * @property {number} [height]
 */

/**
 * Everything a renderer needs to draw one frame. `plot` and the scales are absent when there are no bars.
 * @typedef {object} RenderEnv
 * @property {CanvasRenderingContext2D} ctx Already scaled for the device pixel ratio.
 * @property {number} width Canvas width in CSS pixels.
 * @property {number} height Canvas height in CSS pixels.
 * @property {ChartTheme} theme
 * @property {Rect} [plot] Price area.
 * @property {import('./scales.js').LinearScale} [xScale] Bar index → x.
 * @property {import('./scales.js').LinearScale} [yScale] Price → y.
 * @property {Bar[]} [points] Bars being drawn.
 * @property {number | null} [hoverIndex] Bar under the pointer.
 * @property {(value: number) => string} [formatPrice]
 * @property {(value: number, step: number) => string} [formatAxisPrice]
 */

/**
 * Data shown by the chart.
 * @typedef {object} ChartData
 * @property {Bar[]} points Bars, oldest first.
 * @property {number | null} reference Baseline price that decides the up/down color.
 * @property {boolean} showReference Draw the dotted line at `reference`.
 * @property {number | null} xEnd Timestamp the x axis should extend to (e.g. the session close on 1D).
 */

/** Colors used when the CSS variables aren't available. */
const FALLBACK_THEME = {
  up: '#00C805',
  down: '#FF5000',
  reference: '#5F6368',
  crosshair: '#7E8388',
  grid: '#1A1C1E',
  text: '#8A8F94',
  background: '#000000',
  font: '"Segoe UI", system-ui, sans-serif',
};

/**
 * Canvas stock chart with Robinhood's look: no axes by default, a dotted previous-close line and a
 * hover "scrub" that reports the bar under the cursor. Knows nothing about tickers or the app; feed
 * it bars + overlay specs and it renders.
 *
 * Events: `hover` `({ index, point } | null)` when the bar under the pointer changes, and null
 * when the pointer leaves or the data is replaced.
 */
export class StockChart extends EventEmitter {
  #frame = 0;
  /** @type {{ plot: Rect, volume: Rect | null, xScale: LinearScale, yScale: LinearScale } | null} Cached until data or size changes. */
  #layout = null;
  /** @type {ResolvedOverlay[]} */
  #resolved = [];
  /** @type {number | null} */
  #hoverIndex = null;

  /**
   * Create a chart filling `container` (resizes with it).
   * @param {HTMLElement} container Element the canvas is appended to; also where CSS theme variables are read.
   * @param {object} [options]
   * @param {boolean} [options.interactive=true] Enable the hover scrub.
   * @param {(t: number) => string} [options.formatTime] Crosshair time label.
   * @param {(t: number) => string} [options.formatAxisTime] Time-axis tick label.
   * @param {(value: number) => string} [options.formatPrice] Price labels on lines and markers.
   * @param {(value: number, step: number) => string} [options.formatAxisPrice] Price-axis tick label.
   */
  constructor(container, { interactive = true, formatTime, formatAxisTime, formatPrice, formatAxisPrice } = {}) {
    super();
    this.container = container;
    this.formatTime = formatTime ?? ((t) => new Date(t).toLocaleString());
    this.formatAxisTime = formatAxisTime ?? ((t) => new Date(t).toLocaleDateString());
    this.formatPrice = formatPrice ?? ((v) => v.toFixed(2));
    this.formatAxisPrice = formatAxisPrice ?? ((v, step) => v.toFixed(step >= 1 ? 0 : 2));
    this.theme = { ...FALLBACK_THEME, ...readCssTheme(container) };

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'stock-chart__canvas';
    this.container.append(this.canvas);
    this.ctx = this.canvas.getContext('2d');

    this.data = { points: [], reference: null, showReference: false, xEnd: null };
    this.timeIndex = new TimeIndex([]);
    this.type = 'line';
    this.options = { showVolume: false, showGrid: false };
    this.overlaySpecs = [];
    /** @type {Bar[]} Daily history for `daily_sma` overlays. */
    this.dailyPoints = [];
    /** @type {Map<string, Array<{ t: number, v: number }>>} Economic series for `macro_series` overlays, by source. */
    this.macroSeries = new Map();
    this.message = null;
    this.size = { width: 1, height: 1, dpr: 1 };

    this.resizeObserver = new ResizeObserver(() => this.#resize());
    this.resizeObserver.observe(container);
    if (interactive) {
      this.canvas.addEventListener('pointermove', this.#onPointerMove);
      this.canvas.addEventListener('pointerdown', this.#onPointerMove);
      this.canvas.addEventListener('pointerleave', this.#onPointerLeave);
    }
    this.#resize();
  }

  /**
   * Show new data. Clears any message and the hover position.
   * @param {Partial<ChartData>} [data]
   */
  setData({ points = [], reference = null, showReference = false, xEnd = null } = {}) {
    this.data = { points, reference, showReference, xEnd };
    this.timeIndex = new TimeIndex(points);
    this.message = null;
    if (this.#hoverIndex != null) {
      this.#hoverIndex = null;
      this.emit('hover', null);
    }
    this.#invalidate();
  }

  /**
   * Replace the bars (e.g. after a real-time tick) without resetting the hover position.
   * @param {Bar[]} points
   */
  updatePoints(points) {
    this.data = { ...this.data, points };
    this.timeIndex = new TimeIndex(points);
    if (this.#hoverIndex != null && this.#hoverIndex >= points.length) this.#hoverIndex = points.length - 1;
    this.#invalidate();
  }

  /** @returns {boolean} True while the user is scrubbing the chart. */
  get isHovering() {
    return this.#hoverIndex != null;
  }

  /**
   * @param {ChartType} type How to draw the price.
   */
  setType(type) {
    if (type === this.type) return;
    this.type = type;
    this.#invalidate();
  }

  /**
   * Merge display options.
   * @param {Partial<{ showVolume: boolean, showGrid: boolean }>} options
   */
  setOptions(options) {
    this.options = { ...this.options, ...options };
    this.#invalidate();
  }

  /**
   * Replace the overlays drawn on top of the price.
   * @param {OverlaySpec[] | null | undefined} specs
   */
  setOverlays(specs) {
    this.overlaySpecs = specs ?? [];
    this.#invalidate();
  }

  /**
   * Daily bars that `daily_sma` overlays average over. They can reach back further than the bars on
   * screen, so long moving averages show from the first visible bar.
   * @param {Bar[] | null | undefined} points Daily bars, oldest first.
   */
  setDailyHistory(points) {
    this.dailyPoints = points ?? [];
    this.#invalidate();
  }

  /**
   * An economic series that `macro_series` overlays with this `source` draw.
   * @param {string} source e.g. `global-m2`.
   * @param {Array<{ t: number, v: number }>} points Oldest first.
   */
  setMacroSeries(source, points) {
    this.macroSeries.set(source, points ?? []);
    this.#invalidate();
  }

  /**
   * Replace any of the label formatters (omitted ones are kept).
   * @param {object} formatters
   * @param {(t: number) => string} [formatters.formatTime]
   * @param {(t: number) => string} [formatters.formatAxisTime]
   * @param {(value: number) => string} [formatters.formatPrice]
   * @param {(value: number, step: number) => string} [formatters.formatAxisPrice]
   */
  setFormatters({ formatTime, formatAxisTime, formatPrice, formatAxisPrice }) {
    if (formatTime) this.formatTime = formatTime;
    if (formatAxisTime) this.formatAxisTime = formatAxisTime;
    if (formatPrice) this.formatPrice = formatPrice;
    if (formatAxisPrice) this.formatAxisPrice = formatAxisPrice;
    this.requestRender();
  }

  /**
   * Centered text, e.g. "Loading…" or an error. Cleared by the next setData().
   * @param {string | null} text Null removes the message.
   */
  setMessage(text) {
    this.message = text;
    this.requestRender();
  }

  /** @returns {'up' | 'down'} Whether the last close is at or above the reference (or first open). */
  get trend() {
    const { points, reference } = this.data;
    if (!points.length) return 'up';
    const baseline = Number.isFinite(reference) ? reference : points[0].o;
    return points[points.length - 1].c >= baseline ? 'up' : 'down';
  }

  /**
   * Current value of each indicator overlay at a bar index (defaults to the last bar).
   * @param {number} [index] Bar index.
   * @returns {Map<string, number | null>} Value by overlay id (bands report their middle line; rescaled
   *   series report their own units, not the fitted price).
   */
  overlayValuesAt(index = this.data.points.length - 1) {
    const values = new Map();
    for (const o of this.#resolved) {
      if (o.kind === 'line') values.set(o.id, (o.rawValues ?? o.values)[index] ?? null);
      else if (o.kind === 'band') values.set(o.id, o.middle[index] ?? null);
    }
    return values;
  }

  /** Schedule a redraw on the next animation frame (multiple calls per frame draw once). */
  requestRender() {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#render();
    });
  }

  /** Stop rendering, stop observing resizes and remove the canvas. */
  destroy() {
    cancelAnimationFrame(this.#frame);
    this.resizeObserver.disconnect();
    this.canvas.remove();
  }

  /** Re-resolve overlays and drop the cached layout after data, type, options or overlays change. */
  #invalidate() {
    this.#resolved = resolveOverlays(this.overlaySpecs, this.data.points, this.timeIndex, this.dailyPoints, this.macroSeries);
    this.#layout = null;
    this.requestRender();
  }

  /** Match the canvas backing store to the container size and device pixel ratio, then redraw. */
  #resize() {
    const rect = this.container.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.floor(rect.width));
    const height = Math.max(1, Math.floor(rect.height));
    this.size = { width, height, dpr };
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;
    this.#layout = null;
    this.#render(); // render synchronously: resizing a canvas clears it
  }

  /**
   * Work out the plot and volume areas and the x/y scales for the current data and overlays.
   * @returns {{ plot: Rect, volume: Rect | null, xScale: LinearScale, yScale: LinearScale }}
   */
  #computeLayout() {
    const { width, height } = this.size;
    const { points, reference, showReference, xEnd } = this.data;
    const { showVolume, showGrid } = this.options;

    const padTop = 30;
    const padBottom = showGrid ? 26 : 10;
    const gutter = showGrid ? 64 : 0;
    const left = 4;
    const right = width - 6 - gutter;
    const volumeHeight = showVolume ? Math.max(28, Math.round((height - padTop - padBottom) * 0.18)) : 0;
    const plot = { left, right, top: padTop, bottom: height - padBottom - (volumeHeight ? volumeHeight + 8 : 0) };
    plot.width = Math.max(1, plot.right - plot.left);
    plot.height = Math.max(1, plot.bottom - plot.top);
    const volume = volumeHeight ? { left, right, top: plot.bottom + 8, bottom: height - padBottom } : null;

    // X: bar indexes. Leave room for the rest of a live session and for overlays drawn in the future.
    const n = points.length;
    let maxIndex = Math.max(n - 1, 0);
    if (xEnd && n) maxIndex = Math.max(maxIndex, this.timeIndex.toIndex(xEnd));
    for (const o of this.#resolved) {
      if (o.kind === 'path') for (const p of o.pts) maxIndex = Math.max(maxIndex, p.i);
      if (o.kind === 'segment') maxIndex = Math.max(maxIndex, o.i0, o.i1);
    }
    maxIndex = Math.min(maxIndex, Math.max(n - 1, 1) * 2 + 10);
    const pad = this.type === 'candlestick' ? 0.6 : 0;
    const xScale = n <= 1 ? new LinearScale(-1, 1, plot.left, plot.right) : new LinearScale(-pad, maxIndex + pad, plot.left, plot.right);

    // Y: fit the bars, then let overlays widen the range by at most one data range in each direction,
    // so a far-away line can't squash the price action into a sliver.
    const wicks = this.type === 'candlestick';
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) {
      lo = Math.min(lo, wicks ? p.l : p.c);
      hi = Math.max(hi, wicks ? p.h : p.c);
    }
    if (showReference && Number.isFinite(reference)) {
      lo = Math.min(lo, reference);
      hi = Math.max(hi, reference);
    }
    if (!Number.isFinite(lo)) {
      lo = 0;
      hi = 1;
    }
    const span = Math.max(hi - lo, Math.abs(hi) * 0.002, 1e-6);
    const limitLo = lo - span;
    const limitHi = hi + span;
    for (const value of overlayPrices(this.#resolved)) {
      if (value >= limitLo && value <= limitHi) {
        lo = Math.min(lo, value);
        hi = Math.max(hi, value);
      }
    }
    const padY = Math.max(hi - lo, span) * 0.08;
    const yScale = new LinearScale(lo - padY, hi + padY, plot.bottom, plot.top);

    return { plot, volume, xScale, yScale };
  }

  /** Draw one frame: grid, background overlays, reference line, price, foreground overlays, volume, crosshair. */
  #render() {
    const { ctx } = this;
    const { width, height, dpr } = this.size;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const { points } = this.data;
    const baseEnv = { ctx, width, height, theme: this.theme };
    if (!points.length) {
      if (this.message) drawMessage(baseEnv, this.message);
      return;
    }

    this.#layout ??= this.#computeLayout();
    const { plot, volume, xScale, yScale } = this.#layout;
    const env = {
      ...baseEnv,
      plot,
      xScale,
      yScale,
      points,
      hoverIndex: this.#hoverIndex,
      formatPrice: this.formatPrice,
      formatAxisPrice: this.formatAxisPrice,
    };
    const color = this.trend === 'down' ? this.theme.down : this.theme.up;

    if (this.options.showGrid) {
      drawGrid(env, niceTicks(yScale.d0, yScale.d1, 5));
      drawTimeAxis(env, this.formatAxisTime);
    }

    clipTo(ctx, plot, () => drawOverlayBackground(env, this.#resolved));
    if (this.data.showReference && Number.isFinite(this.data.reference)) drawReferenceLine(env, this.data.reference);
    clipTo(ctx, plot, () => {
      if (this.type === 'candlestick') drawCandles(env);
      else if (this.type === 'area') drawAreaSeries(env, color);
      else drawLineSeries(env, color);
    });
    drawOverlayForeground(env, this.#resolved);
    if (volume) drawVolume(env, volume);
    if (this.#hoverIndex != null && points[this.#hoverIndex]) {
      drawCrosshair(env, this.#hoverIndex, color, this.formatTime(points[this.#hoverIndex].t));
    }
    if (this.message) drawMessage(env, this.message);
  }

  /**
   * Snap the hover position to the nearest bar and emit `hover` when it changes.
   * @param {PointerEvent} event
   */
  #onPointerMove = (event) => {
    const n = this.data.points.length;
    if (!n || !this.#layout) return;
    const rect = this.canvas.getBoundingClientRect();
    const index = Math.max(0, Math.min(n - 1, Math.round(this.#layout.xScale.invert(event.clientX - rect.left))));
    if (index === this.#hoverIndex) return;
    this.#hoverIndex = index;
    this.requestRender();
    this.emit('hover', { index, point: this.data.points[index] });
  };

  /** Clear the hover position and emit `hover` with null. */
  #onPointerLeave = () => {
    if (this.#hoverIndex == null) return;
    this.#hoverIndex = null;
    this.requestRender();
    this.emit('hover', null);
  };
}

/**
 * Run `draw` clipped to the plot area (with a few pixels of slack for line width).
 * @param {CanvasRenderingContext2D} ctx
 * @param {Rect} plot
 * @param {() => void} draw
 */
function clipTo(ctx, plot, draw) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.left - 2, plot.top - 4, plot.width + 4, plot.height + 8);
  ctx.clip();
  draw();
  ctx.restore();
}

/**
 * Read chart colors from the CSS custom properties in effect on an element.
 * @param {Element} element
 * @returns {Partial<ChartTheme>} Only the variables that are set.
 */
function readCssTheme(element) {
  const style = getComputedStyle(element);
  const read = (name) => style.getPropertyValue(name).trim();
  const theme = {
    up: read('--green'),
    down: read('--red'),
    reference: read('--chart-reference'),
    crosshair: read('--chart-crosshair'),
    grid: read('--chart-grid'),
    text: read('--text-muted'),
    background: read('--bg'),
    font: read('--font-sans'),
  };
  return Object.fromEntries(Object.entries(theme).filter(([, value]) => value));
}
