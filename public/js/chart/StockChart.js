import { EventEmitter } from '../core/EventEmitter.js';
import { LinearScale, TimeIndex, niceTicks } from './scales.js';
import { fitToRange, overlayPrices, resolveOverlays } from './overlays.js';
import { drawAreaSeries, drawCandles, drawLineSeries } from './renderers/priceRenderer.js';
import { drawOverlayBackground, drawOverlayForeground } from './renderers/overlayRenderer.js';
import {
  drawAxisCrosshair,
  drawCrosshair,
  drawGrid,
  drawMessage,
  drawPriceTag,
  drawReferenceLine,
  drawTimeAxis,
  drawTimeGrid,
  drawVolume,
} from './renderers/guidesRenderer.js';

/** Fewest bars a zoomed-in navigable chart shows. */
const MIN_VISIBLE_BARS = 8;
/** Share of the view that must still show data when panning past either end. */
const PAN_KEEP = 0.15;
/** A vertical drag on the plot this far (px), and steeper than it is wide, turns off price autoscale. */
const VERTICAL_PAN_THRESHOLD = 24;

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
 * @property {string} crosshairFill Background of the crosshair's axis labels.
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
 * @property {number} [maxBarWidth] Widest a candle body may get, in CSS pixels.
 */

/**
 * Areas and scales of one frame, plus the overlays as drawn (rescaled series refit to the bars in view).
 * @typedef {object} ChartLayout
 * @property {Rect} plot
 * @property {Rect | null} volume
 * @property {LinearScale} xScale
 * @property {LinearScale} yScale
 * @property {[number, number]} defaultX Bar-index window that shows everything.
 * @property {ResolvedOverlay[]} overlays
 */

/**
 * What a frame showed, for panes that follow the chart.
 * @typedef {object} ChartFrame
 * @property {Bar[]} points Bars drawn.
 * @property {Rect} plot Price area (CSS pixels from the canvas' left edge).
 * @property {LinearScale} xScale Bar index → x.
 * @property {number} width Canvas width in CSS pixels.
 * @property {number | null} hoverIndex Bar under the pointer.
 */

/**
 * Pan/zoom state of a navigable chart. `x` is the visible bar-index window (null = the default
 * fit); `y` is a manual price range (null = autoscale to the visible bars).
 * @typedef {object} ChartView
 * @property {{ from: number, to: number } | null} x
 * @property {{ lo: number, hi: number } | null} y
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
  crosshairFill: '#3A3F45',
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
 * With `navigable: true` it also behaves like a trading terminal: price and time axes are always
 * drawn, the mouse wheel zooms, dragging the plot pans (vertically too, which turns off price
 * autoscale), dragging the price axis stretches the price range and dragging the time axis
 * stretches time. Double-click the price axis to autoscale again, the time axis to reset time,
 * or the plot to reset both. While autoscaling, the price range (and rescaled series such as
 * Global M2) fit only the bars in view.
 *
 * Events: `hover` `({ index, point } | null)` when the bar under the pointer changes, and null
 * when the pointer leaves or the data is replaced; `view` `(ChartView)` when a navigable chart is
 * panned, zoomed or reset; `frame` `(ChartFrame | null)` after every redraw (null without bars), so
 * panes under the chart (e.g. RSI) can line up with it.
 */
export class StockChart extends EventEmitter {
  #frame = 0;
  /**
   * @type {ChartLayout | null}
   * Cached until data, size or view changes.
   */
  #layout = null;
  /** @type {ResolvedOverlay[]} */
  #resolved = [];
  /** @type {number | null} */
  #hoverIndex = null;
  /** @type {ChartView} */
  #view = { x: null, y: null };
  /** @type {{ x: number, y: number } | null} Pointer position (navigable charts draw a full crosshair). */
  #pointer = null;
  /** @type {null | { zone: 'plot' | 'price' | 'time', id: number, x: number, y: number, from: number, to: number, lo: number, hi: number, panY: boolean }} */
  #drag = null;

  /**
   * Create a chart filling `container` (resizes with it).
   * @param {HTMLElement} container Element the canvas is appended to; also where CSS theme variables are read.
   * @param {object} [options]
   * @param {boolean} [options.interactive=true] Enable the hover scrub.
   * @param {boolean} [options.navigable=false] Axes always on, plus zoom and pan (see the class docs).
   * @param {(t: number) => string} [options.formatTime] Crosshair time label.
   * @param {(t: number) => string} [options.formatAxisTime] Time-axis tick label.
   * @param {(value: number) => string} [options.formatPrice] Price labels on lines and markers.
   * @param {(value: number, step: number) => string} [options.formatAxisPrice] Price-axis tick label.
   */
  constructor(container, { interactive = true, navigable = false, formatTime, formatAxisTime, formatPrice, formatAxisPrice } = {}) {
    super();
    this.container = container;
    this.navigable = navigable;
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
    if (navigable) {
      this.canvas.classList.add('is-navigable');
      this.canvas.addEventListener('pointerdown', this.#onNavPointerDown);
      this.canvas.addEventListener('pointermove', this.#onNavPointerMove);
      this.canvas.addEventListener('pointerup', this.#onNavPointerUp);
      this.canvas.addEventListener('pointercancel', this.#onNavPointerUp);
      this.canvas.addEventListener('pointerleave', this.#onPointerLeave);
      this.canvas.addEventListener('wheel', this.#onWheel, { passive: false });
      this.canvas.addEventListener('dblclick', this.#onDoubleClick);
    } else if (interactive) {
      this.canvas.addEventListener('pointermove', this.#onPointerMove);
      this.canvas.addEventListener('pointerdown', this.#onPointerMove);
      this.canvas.addEventListener('pointerleave', this.#onPointerLeave);
    }
    this.#resize();
  }

  /**
   * Show new data. Clears any message and the hover position. A navigable chart's pan/zoom resets
   * when the bars are different ones (not when the same bars come back with new settings).
   * @param {Partial<ChartData>} [data]
   */
  setData({ points = [], reference = null, showReference = false, xEnd = null } = {}) {
    const newBars = points !== this.data.points;
    this.data = { points, reference, showReference, xEnd };
    this.timeIndex = new TimeIndex(points);
    this.message = null;
    if (this.#hoverIndex != null) {
      this.#hoverIndex = null;
      this.emit('hover', null);
    }
    if (newBars) this.#setView({ x: null, y: null });
    this.#invalidate();
  }

  /**
   * Replace the bars (e.g. after a real-time tick) without resetting the hover position. A zoomed
   * view that shows the newest bar slides along with new bars.
   * @param {Bar[]} points
   */
  updatePoints(points) {
    const added = points.length - this.data.points.length;
    const x = this.#view.x;
    if (x && added > 0 && x.to >= this.data.points.length - 1) this.#view = { ...this.#view, x: { from: x.from + added, to: x.to + added } };
    this.data = { ...this.data, points };
    this.timeIndex = new TimeIndex(points);
    if (this.#hoverIndex != null && this.#hoverIndex >= points.length) this.#hoverIndex = points.length - 1;
    this.#invalidate();
  }

  /** @returns {boolean} True while the user is scrubbing the chart. */
  get isHovering() {
    return this.#hoverIndex != null;
  }

  /** @returns {ChartView} Current pan/zoom state (navigable charts). */
  get view() {
    return this.#view;
  }

  /** Back to the default fit: every bar in view, price autoscaled. */
  resetView() {
    this.#setView({ x: null, y: null });
  }

  /**
   * Turn price autoscale on (fit the bars in view) or off (freeze the current price range).
   * @param {boolean} on
   */
  setAutoScale(on) {
    if (on) this.#setView({ ...this.#view, y: null });
    else if (this.#layout) this.#setView({ ...this.#view, y: { lo: this.#layout.yScale.d0, hi: this.#layout.yScale.d1 } });
  }

  /**
   * Zoom time in (factor < 1) or out (factor > 1), keeping the newest bars in view anchored.
   * @param {number} factor Multiplies the number of bars in view.
   */
  zoomBy(factor) {
    const layout = this.#currentLayout();
    if (!layout) return;
    const { d0, d1 } = layout.xScale;
    this.#setXWindow(d1 - (d1 - d0) * factor, d1, 'right');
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
    /** @type {number[]} Closes of the bars, for refitting rescaled series to the bars in view. */
    this.closes = this.data.points.map((p) => p.c);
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

  /** @returns {boolean} Draw the price and time axes. */
  get #axes() {
    return this.navigable || this.options.showGrid;
  }

  /** @returns {ChartLayout | null} The layout, computed if needed (null without bars). */
  #currentLayout() {
    if (!this.data.points.length) return null;
    this.#layout ??= this.#computeLayout();
    return this.#layout;
  }

  /**
   * Work out the plot and volume areas and the x/y scales for the current data, overlays and view.
   * @returns {ChartLayout}
   */
  #computeLayout() {
    const { width, height } = this.size;
    const { points, xEnd } = this.data;
    const { showVolume } = this.options;
    const showGrid = this.#axes;

    const padTop = this.navigable ? 12 : 30;
    const padBottom = showGrid ? (this.navigable ? 28 : 26) : 10;
    const gutter = showGrid ? (this.navigable ? 76 : 64) : 0;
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
    const pad = this.type === 'candlestick' || this.navigable ? 0.6 : 0;
    /** @type {[number, number]} */
    const defaultX = n <= 1 ? [-1, 1] : [-pad, maxIndex + pad];
    const xWindow = this.#view.x ? [this.#view.x.from, this.#view.x.to] : defaultX;
    const xScale = new LinearScale(xWindow[0], xWindow[1], plot.left, plot.right);

    // Bars in view. A navigable chart fits the price (and rescaled series) to just these.
    const zoomed = Boolean(this.#view.x);
    const i0 = zoomed ? Math.max(0, Math.min(n - 1, Math.ceil(xWindow[0] - 0.5))) : 0;
    const i1 = zoomed ? Math.max(i0, Math.min(n - 1, Math.floor(xWindow[1] + 0.5))) : n - 1;
    const overlays = zoomed ? this.#resolved.map((o) => (o.rawValues ? { ...o, values: fitToRange(o.rawValues, this.closes, i0, i1) } : o)) : this.#resolved;

    let yScale;
    if (this.#view.y) {
      yScale = new LinearScale(this.#view.y.lo, this.#view.y.hi, plot.bottom, plot.top);
    } else {
      const [lo, hi] = this.#fitPrices(i0, i1, overlays, zoomed ? { from: xWindow[0], to: xWindow[1] } : undefined);
      yScale = new LinearScale(lo, hi, plot.bottom, plot.top);
    }
    return { plot, volume, xScale, yScale, defaultX, overlays };
  }

  /**
   * Price range that fits bars `i0`–`i1` and the overlays near them, padded a little.
   * @param {number} i0
   * @param {number} i1
   * @param {ResolvedOverlay[]} overlays
   * @param {{ from: number, to: number }} [window] Only count overlay prices drawn in this bar window.
   * @returns {[number, number]}
   */
  #fitPrices(i0, i1, overlays, window) {
    const { points, reference, showReference } = this.data;
    // Fit the bars, then let overlays widen the range by at most one data range in each direction,
    // so a far-away line can't squash the price action into a sliver.
    const wicks = this.type === 'candlestick';
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = i0; i <= i1; i++) {
      const p = points[i];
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
    for (const value of overlayPrices(overlays, window)) {
      if (value >= limitLo && value <= limitHi) {
        lo = Math.min(lo, value);
        hi = Math.max(hi, value);
      }
    }
    const padY = Math.max(hi - lo, span) * 0.08;
    return [lo - padY, hi + padY];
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
      this.emit('frame', null);
      return;
    }

    this.#layout ??= this.#computeLayout();
    const { plot, volume, xScale, yScale, overlays } = this.#layout;
    const env = {
      ...baseEnv,
      plot,
      xScale,
      yScale,
      points,
      hoverIndex: this.#hoverIndex,
      formatPrice: this.formatPrice,
      formatAxisPrice: this.formatAxisPrice,
      maxBarWidth: this.navigable ? 48 : 14,
    };
    const color = this.trend === 'down' ? this.theme.down : this.theme.up;

    if (this.navigable) {
      drawGrid(env, niceTicks(yScale.d0, yScale.d1, Math.max(4, Math.round(plot.height / 64))));
      drawTimeGrid(env, this.formatAxisTime);
    } else if (this.options.showGrid) {
      drawGrid(env, niceTicks(yScale.d0, yScale.d1, 5));
      drawTimeAxis(env, this.formatAxisTime);
    }

    clipTo(ctx, plot, () => drawOverlayBackground(env, overlays));
    if (this.data.showReference && Number.isFinite(this.data.reference)) drawReferenceLine(env, this.data.reference);
    clipTo(ctx, plot, () => {
      if (this.type === 'candlestick') drawCandles(env);
      else if (this.type === 'area') drawAreaSeries(env, color);
      else drawLineSeries(env, color);
    });
    drawOverlayForeground(env, overlays);
    if (volume) drawVolume(env, volume);
    if (this.navigable) drawPriceTag(env, points[points.length - 1].c, color, this.theme.background);
    if (this.#hoverIndex != null && points[this.#hoverIndex]) {
      const label = this.formatTime(points[this.#hoverIndex].t);
      if (this.navigable) {
        drawCrosshair(env, this.#hoverIndex, color, '');
        if (this.#pointer) drawAxisCrosshair(env, this.#pointer.y, this.#hoverIndex, label);
      } else {
        drawCrosshair(env, this.#hoverIndex, color, label);
      }
    }
    if (this.message) drawMessage(env, this.message);
    this.emit('frame', { points, plot, xScale, width, hoverIndex: this.#hoverIndex });
  }

  // ---- navigation (navigable charts) -------------------------------------------------------

  /**
   * Replace the view, redraw and emit `view`.
   * @param {ChartView} view
   */
  #setView(view) {
    const same = sameRange(view.x, this.#view.x, 'from', 'to') && sameRange(view.y, this.#view.y, 'lo', 'hi');
    this.#view = view;
    if (same) return;
    this.#layout = null;
    this.requestRender();
    this.emit('view', view);
  }

  /**
   * Show bars `from`–`to`, limited to a sensible zoom and to keep some data on screen.
   * @param {number} from
   * @param {number} to
   * @param {'left' | 'right' | number} [anchor='right'] What stays put when the span is clamped:
   *   an edge or a bar index.
   */
  #setXWindow(from, to, anchor = 'right') {
    const n = this.data.points.length;
    if (n < 2) return;
    const maxSpan = Math.max(n * 1.6, MIN_VISIBLE_BARS * 2);
    const minSpan = Math.min(MIN_VISIBLE_BARS, n);
    let span = to - from;
    const clamped = Math.min(maxSpan, Math.max(minSpan, span));
    if (clamped !== span) {
      if (anchor === 'right') from = to - clamped;
      else if (anchor === 'left') to = from + clamped;
      else {
        const ratio = (anchor - from) / span;
        from = anchor - ratio * clamped;
        to = from + clamped;
      }
      span = clamped;
    }
    // Keep at least PAN_KEEP of the view on the data.
    const keep = span * PAN_KEEP;
    if (to < keep) {
      to = keep;
      from = to - span;
    }
    if (from > n - 1 - keep) {
      from = n - 1 - keep;
      to = from + span;
    }
    this.#setView({ ...this.#view, x: { from, to } });
  }

  /**
   * Which part of the canvas a point is on.
   * @param {number} x CSS pixels from the canvas' left edge.
   * @param {number} y CSS pixels from the top.
   * @returns {'plot' | 'price' | 'time' | null}
   */
  #zoneAt(x, y) {
    const layout = this.#currentLayout();
    if (!layout) return null;
    const bottom = layout.volume?.bottom ?? layout.plot.bottom;
    if (y > bottom + 4) return 'time';
    if (x > layout.plot.right) return 'price';
    return 'plot';
  }

  /**
   * Pointer position relative to the canvas.
   * @param {PointerEvent | WheelEvent | MouseEvent} event
   * @returns {{ x: number, y: number }}
   */
  #local(event) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  /** @param {PointerEvent} event Start panning (plot) or stretching (price or time axis). */
  #onNavPointerDown = (event) => {
    if (event.button !== 0 || this.#drag) return;
    const layout = this.#currentLayout();
    if (!layout) return;
    const { x, y } = this.#local(event);
    const zone = this.#zoneAt(x, y);
    if (!zone) return;
    event.preventDefault();
    this.canvas.setPointerCapture(event.pointerId);
    this.#clearHover();
    this.#drag = {
      zone,
      id: event.pointerId,
      x,
      y,
      from: layout.xScale.d0,
      to: layout.xScale.d1,
      lo: layout.yScale.d0,
      hi: layout.yScale.d1,
      panY: Boolean(this.#view.y),
    };
    this.canvas.dataset.drag = zone;
  };

  /** @param {PointerEvent} event Drag in progress, or hover. */
  #onNavPointerMove = (event) => {
    const { x, y } = this.#local(event);
    const drag = this.#drag;
    if (!drag) {
      this.#updateHover(x, y);
      return;
    }
    if (event.pointerId !== drag.id) return;
    const layout = this.#currentLayout();
    if (!layout) return;
    const { plot } = layout;
    const dx = x - drag.x;
    const dy = y - drag.y;
    const barsPerPx = (drag.to - drag.from) / plot.width;
    const pricePerPx = (drag.hi - drag.lo) / plot.height;

    if (drag.zone === 'plot') {
      this.#setXWindow(drag.from - dx * barsPerPx, drag.to - dx * barsPerPx);
      if (!drag.panY && Math.abs(dy) > VERTICAL_PAN_THRESHOLD && Math.abs(dy) > Math.abs(dx)) drag.panY = true;
      if (drag.panY) this.#setView({ ...this.#view, y: { lo: drag.lo + dy * pricePerPx, hi: drag.hi + dy * pricePerPx } });
    } else if (drag.zone === 'price') {
      // Drag down → more price range (chart squashes); up → less (chart stretches).
      const mid = (drag.lo + drag.hi) / 2;
      const half = ((drag.hi - drag.lo) / 2) * Math.exp(dy * 0.006);
      this.#setView({ ...this.#view, y: { lo: mid - half, hi: mid + half } });
    } else {
      // Drag right → fewer bars (zoom in); left → more bars. The newest edge stays put.
      const span = (drag.to - drag.from) * Math.exp(-dx * 0.005);
      this.#setXWindow(drag.to - span, drag.to, 'right');
    }
  };

  /** @param {PointerEvent} event End a drag. */
  #onNavPointerUp = (event) => {
    if (!this.#drag || event.pointerId !== this.#drag.id) return;
    this.#drag = null;
    delete this.canvas.dataset.drag;
    if (this.canvas.hasPointerCapture(event.pointerId)) this.canvas.releasePointerCapture(event.pointerId);
    const { x, y } = this.#local(event);
    this.#updateHover(x, y);
  };

  /** @param {WheelEvent} event Zoom time around the pointer (price, over the price axis); horizontal scroll pans. */
  #onWheel = (event) => {
    const layout = this.#currentLayout();
    if (!layout) return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? layout.plot.height : 1;
    const deltaX = event.deltaX * unit;
    const deltaY = event.deltaY * unit;
    const { x, y } = this.#local(event);
    const { xScale, yScale, plot } = layout;

    if (this.#zoneAt(x, y) === 'price') {
      const anchor = yScale.invert(Math.min(Math.max(y, plot.top), plot.bottom));
      const factor = Math.exp(deltaY * 0.0015);
      this.#setView({ ...this.#view, y: { lo: anchor - (anchor - yScale.d0) * factor, hi: anchor + (yScale.d1 - anchor) * factor } });
      return;
    }
    const panPx = event.shiftKey ? deltaY : Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : 0;
    if (panPx) {
      const bars = panPx * ((xScale.d1 - xScale.d0) / plot.width);
      this.#setXWindow(xScale.d0 + bars, xScale.d1 + bars);
    } else {
      const anchor = xScale.invert(Math.min(Math.max(x, plot.left), plot.right));
      const factor = Math.exp(deltaY * 0.0015);
      this.#setXWindow(anchor - (anchor - xScale.d0) * factor, anchor + (xScale.d1 - anchor) * factor, anchor);
    }
    this.#updateHover(x, y);
  };

  /** @param {MouseEvent} event Price axis → autoscale; time axis → default time window; plot → both. */
  #onDoubleClick = (event) => {
    const { x, y } = this.#local(event);
    const zone = this.#zoneAt(x, y);
    if (zone === 'price') this.#setView({ ...this.#view, y: null });
    else if (zone === 'time') this.#setView({ ...this.#view, x: null });
    else if (zone === 'plot') this.resetView();
  };

  /**
   * Hover the bar under a point inside the plot (or clear the hover outside it) and set the cursor.
   * @param {number} x
   * @param {number} y
   */
  #updateHover(x, y) {
    const zone = this.#zoneAt(x, y);
    this.canvas.dataset.zone = zone ?? '';
    const layout = this.#layout;
    if (zone !== 'plot' || !layout) {
      this.#clearHover();
      return;
    }
    this.#pointer = { x, y };
    const n = this.data.points.length;
    const index = Math.max(0, Math.min(n - 1, Math.round(layout.xScale.invert(x))));
    this.requestRender();
    if (index === this.#hoverIndex) return;
    this.#hoverIndex = index;
    this.emit('hover', { index, point: this.data.points[index] });
  }

  /** Drop the pointer and hover (emitting `hover` null if there was one). */
  #clearHover() {
    this.#pointer = null;
    this.#onPointerLeave();
    this.requestRender();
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
    if (this.#drag) return; // captured: the drag keeps going outside the canvas
    this.#pointer = null;
    if (this.#hoverIndex == null) return;
    this.#hoverIndex = null;
    this.requestRender();
    this.emit('hover', null);
  };
}

/**
 * True if two optional ranges are both null or have the same ends.
 * @template {object} T
 * @param {T | null} a
 * @param {T | null} b
 * @param {keyof T} lowKey
 * @param {keyof T} highKey
 * @returns {boolean}
 */
function sameRange(a, b, lowKey, highKey) {
  if (!a || !b) return a === b;
  return a[lowKey] === b[lowKey] && a[highKey] === b[highKey];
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
