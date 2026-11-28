import { toRgba } from '../colors.js';

/**
 * Draws the price itself: Robinhood-style line (dimmed to the right of the cursor while
 * scrubbing), area, or candlesticks. `env` = { ctx, points, xScale, yScale, plot, theme, hoverIndex }.
 */

/** @typedef {import('../StockChart.js').RenderEnv} RenderEnv */

/** Opacity of the part of the chart to the right of the cursor while scrubbing. */
const DIMMED_ALPHA = 0.3;

/**
 * Close-price line. A single bar is drawn as a dot.
 * @param {RenderEnv} env
 * @param {string} color Line color (green or red by trend).
 * @param {number} [lineWidth=2] In CSS pixels.
 */
export function drawLineSeries(env, color, lineWidth = 2) {
  const { ctx, points, xScale, yScale, hoverIndex } = env;
  if (points.length === 1) {
    ctx.beginPath();
    ctx.arc(xScale.map(0), yScale.map(points[0].c), 3, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    return;
  }
  const lastIndex = points.length - 1;
  const split = hoverIndex != null && hoverIndex < lastIndex ? hoverIndex : lastIndex;
  strokeRange(env, 0, split, color, lineWidth, 1);
  if (split < lastIndex) strokeRange(env, split, lastIndex, color, lineWidth, DIMMED_ALPHA);
}

/**
 * Stroke the close line between two bar indexes (inclusive).
 * @param {RenderEnv} env
 * @param {number} from
 * @param {number} to
 * @param {string} color
 * @param {number} lineWidth
 * @param {number} alpha Opacity, 0–1.
 */
function strokeRange({ ctx, points, xScale, yScale }, from, to, color, lineWidth, alpha) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = from; i <= to; i++) {
    const x = xScale.map(i);
    const y = yScale.map(points[i].c);
    if (i === from) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Close-price line over a gradient fill that fades toward the bottom of the plot.
 * @param {RenderEnv} env
 * @param {string} color Line and fill color.
 */
export function drawAreaSeries(env, color) {
  const { ctx, points, xScale, yScale, plot } = env;
  if (points.length > 1) {
    const gradient = ctx.createLinearGradient(0, plot.top, 0, plot.bottom);
    gradient.addColorStop(0, toRgba(color, 0.28));
    gradient.addColorStop(1, toRgba(color, 0));
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(xScale.map(0), plot.bottom);
    for (let i = 0; i < points.length; i++) ctx.lineTo(xScale.map(i), yScale.map(points[i].c));
    ctx.lineTo(xScale.map(points.length - 1), plot.bottom);
    ctx.closePath();
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.restore();
  }
  drawLineSeries(env, color);
}

/**
 * OHLC candlesticks, green when the bar closed at or above its open and red otherwise.
 * @param {RenderEnv} env
 */
export function drawCandles(env) {
  const { ctx, points, xScale, yScale, theme, hoverIndex } = env;
  const step = Math.abs(xScale.map(1) - xScale.map(0));
  const bodyWidth = Math.max(1, Math.min(14, step * 0.65));
  ctx.save();
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const color = p.c >= p.o ? theme.up : theme.down;
    const x = xScale.map(i);
    const wickX = Math.round(x) + 0.5;
    ctx.globalAlpha = hoverIndex != null && i > hoverIndex ? DIMMED_ALPHA : 1;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(wickX, yScale.map(p.h));
    ctx.lineTo(wickX, yScale.map(p.l));
    ctx.stroke();
    const yOpen = yScale.map(p.o);
    const yClose = yScale.map(p.c);
    ctx.fillStyle = color;
    ctx.fillRect(x - bodyWidth / 2, Math.min(yOpen, yClose), bodyWidth, Math.max(1, Math.abs(yClose - yOpen)));
  }
  ctx.restore();
}
