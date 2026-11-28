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
 * Events: 'hover' → { index, point } | null
 */
export class StockChart extends EventEmitter {
  #frame = 0;
  #layout = null;
  #resolved = [];
  #hoverIndex = null;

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

  /** points: [{t,o,h,l,c,v}], reference: baseline price, xEnd: timestamp the x axis should reach. */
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

  /** Replace the bars (e.g. after a real-time tick) without resetting the hover position. */
  updatePoints(points) {
    this.data = { ...this.data, points };
    this.timeIndex = new TimeIndex(points);
    if (this.#hoverIndex != null && this.#hoverIndex >= points.length) this.#hoverIndex = points.length - 1;
    this.#invalidate();
  }

  get isHovering() {
    return this.#hoverIndex != null;
  }

  setType(type) {
    if (type === this.type) return;
    this.type = type;
    this.#invalidate();
  }

  setOptions(options) {
    this.options = { ...this.options, ...options };
    this.#invalidate();
  }

  setOverlays(specs) {
    this.overlaySpecs = specs ?? [];
    this.#invalidate();
  }

  setFormatters({ formatTime, formatAxisTime, formatPrice, formatAxisPrice }) {
    if (formatTime) this.formatTime = formatTime;
    if (formatAxisTime) this.formatAxisTime = formatAxisTime;
    if (formatPrice) this.formatPrice = formatPrice;
    if (formatAxisPrice) this.formatAxisPrice = formatAxisPrice;
    this.requestRender();
  }

  /** Centered text, e.g. "Loading…" or an error. Cleared by the next setData(). */
  setMessage(text) {
    this.message = text;
    this.requestRender();
  }

  get trend() {
    const { points, reference } = this.data;
    if (!points.length) return 'up';
    const baseline = Number.isFinite(reference) ? reference : points[0].o;
    return points[points.length - 1].c >= baseline ? 'up' : 'down';
  }

  /** Current value of each indicator overlay at a bar index (defaults to the last bar). */
  overlayValuesAt(index = this.data.points.length - 1) {
    const values = new Map();
    for (const o of this.#resolved) {
      if (o.kind === 'line') values.set(o.id, o.values[index] ?? null);
      else if (o.kind === 'band') values.set(o.id, o.middle[index] ?? null);
    }
    return values;
  }

  requestRender() {
    if (this.#frame) return;
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0;
      this.#render();
    });
  }

  destroy() {
    cancelAnimationFrame(this.#frame);
    this.resizeObserver.disconnect();
    this.canvas.remove();
  }

  #invalidate() {
    this.#resolved = resolveOverlays(this.overlaySpecs, this.data.points, this.timeIndex);
    this.#layout = null;
    this.requestRender();
  }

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

  #onPointerLeave = () => {
    if (this.#hoverIndex == null) return;
    this.#hoverIndex = null;
    this.requestRender();
    this.emit('hover', null);
  };
}

function clipTo(ctx, plot, draw) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.left - 2, plot.top - 4, plot.width + 4, plot.height + 8);
  ctx.clip();
  draw();
  ctx.restore();
}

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
