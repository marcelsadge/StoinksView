/**
 * Chart furniture: previous-close dotted line, optional grid/axes, volume bars, the scrubbing
 * crosshair and centered status messages.
 */

/** @typedef {import('../StockChart.js').RenderEnv} RenderEnv */
/** @typedef {import('../StockChart.js').Rect} Rect */

/**
 * Robinhood's dotted previous-close line across the plot.
 * @param {RenderEnv} env
 * @param {number} value Price of the line; nothing is drawn if it's off the plot.
 */
export function drawReferenceLine({ ctx, plot, yScale, theme }, value) {
  const y = Math.round(yScale.map(value)) + 0.5;
  if (y < plot.top - 1 || y > plot.bottom + 1) return;
  ctx.save();
  ctx.strokeStyle = theme.reference;
  ctx.lineWidth = 1.6;
  ctx.lineCap = 'round';
  ctx.setLineDash([0.1, 4.5]); // round caps turn tiny dashes into Robinhood's dots
  ctx.beginPath();
  ctx.moveTo(plot.left, y);
  ctx.lineTo(plot.right, y);
  ctx.stroke();
  ctx.restore();
}

/**
 * Horizontal grid lines with price labels in the right-hand gutter.
 * @param {RenderEnv} env
 * @param {number[]} ticks Prices to draw lines at (evenly spaced, see `niceTicks`).
 */
export function drawGrid({ ctx, plot, yScale, theme, formatAxisPrice }, ticks) {
  const step = ticks.length > 1 ? ticks[1] - ticks[0] : 1;
  ctx.save();
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.text;
  ctx.font = `11px ${theme.font}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (const value of ticks) {
    const y = Math.round(yScale.map(value)) + 0.5;
    if (y < plot.top - 1 || y > plot.bottom + 1) continue;
    ctx.beginPath();
    ctx.moveTo(plot.left, y);
    ctx.lineTo(plot.right, y);
    ctx.stroke();
    ctx.fillText(formatAxisPrice(value, step), plot.right + 8, y);
  }
  ctx.restore();
}

/**
 * Two to six evenly spaced time labels along the bottom edge.
 * @param {RenderEnv} env
 * @param {(t: number) => string} formatAxisTime Label for a bar time.
 */
export function drawTimeAxis({ ctx, plot, xScale, points, theme, height }, formatAxisTime) {
  const n = points.length;
  if (n < 2) return;
  const count = Math.max(2, Math.min(6, Math.floor(plot.width / 120)));
  ctx.save();
  ctx.fillStyle = theme.text;
  ctx.font = `11px ${theme.font}`;
  ctx.textBaseline = 'alphabetic';
  for (let k = 0; k < count; k++) {
    const index = Math.round((k / (count - 1)) * (n - 1));
    ctx.textAlign = k === 0 ? 'left' : k === count - 1 ? 'right' : 'center';
    ctx.fillText(formatAxisTime(points[index].t), xScale.map(index), height - 8);
  }
  ctx.restore();
}

/**
 * Time labels on a zoomable chart: one every "nice" number of bars (1, 2, 5, 10, 20, 50…), so
 * labels stay put while panning, with faint vertical grid lines.
 * @param {RenderEnv} env
 * @param {(t: number) => string} formatAxisTime Label for a bar time.
 */
export function drawTimeGrid({ ctx, plot, xScale, points, theme, height }, formatAxisTime) {
  const n = points.length;
  if (!n) return;
  const pxPerBar = Math.abs(xScale.map(1) - xScale.map(0)) || 1;
  const every = niceBarStep(110 / pxPerBar);
  const [i0, i1] = visibleBars(xScale, n);
  ctx.save();
  ctx.strokeStyle = theme.grid;
  ctx.lineWidth = 1;
  ctx.fillStyle = theme.text;
  ctx.font = `11px ${theme.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (let i = Math.ceil(i0 / every) * every; i <= i1; i += every) {
    const x = Math.round(xScale.map(i)) + 0.5;
    if (x < plot.left || x > plot.right) continue;
    ctx.beginPath();
    ctx.moveTo(x, plot.top);
    ctx.lineTo(x, height - 22);
    ctx.stroke();
    const label = formatAxisTime(points[i].t);
    const half = ctx.measureText(label).width / 2;
    ctx.fillText(label, Math.min(Math.max(x, plot.left + half), plot.right - half), height - 8);
  }
  ctx.restore();
}

/**
 * Smallest of 1, 2, 5, 10, 20, 50… that is at least `bars`.
 * @param {number} bars
 * @returns {number}
 */
function niceBarStep(bars) {
  if (bars <= 1) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(bars));
  for (const m of [1, 2, 5, 10]) if (m * magnitude >= bars) return m * magnitude;
  return 10 * magnitude;
}

/**
 * First and last bar index inside the x scale's domain, clamped to the data.
 * @param {import('../scales.js').LinearScale} xScale
 * @param {number} n Number of bars.
 * @returns {[number, number]} `i0 > i1` when no bar is in view.
 */
function visibleBars(xScale, n) {
  const lo = Math.min(xScale.d0, xScale.d1);
  const hi = Math.max(xScale.d0, xScale.d1);
  return [Math.max(0, Math.ceil(lo - 0.5)), Math.min(n - 1, Math.floor(hi + 0.5))];
}

/**
 * Filled price tag in the right-hand axis gutter (e.g. the last price, in the trend color).
 * @param {RenderEnv} env
 * @param {number} value Price; nothing is drawn if it's off the plot.
 * @param {string} color Tag background.
 * @param {string} textColor
 */
export function drawPriceTag({ ctx, plot, yScale, theme, width, formatPrice }, value, color, textColor) {
  const y = yScale.map(value);
  if (y < plot.top - 1 || y > plot.bottom + 1) return;
  axisPill(ctx, theme, formatPrice(value), plot.right + 2, y, width - plot.right - 4, color, textColor);
}

/**
 * The parts of a TradingView-style crosshair that go with the axes: a dashed horizontal line at
 * the pointer, its price in the axis gutter and the hovered bar's time on the time axis.
 * @param {RenderEnv} env
 * @param {number} pointerY Pointer y in CSS pixels.
 * @param {number} index Hovered bar.
 * @param {string} timeLabel
 */
export function drawAxisCrosshair(env, pointerY, index, timeLabel) {
  const { ctx, plot, xScale, yScale, theme, width, height, formatPrice } = env;
  ctx.save();
  if (pointerY >= plot.top && pointerY <= plot.bottom) {
    const y = Math.round(pointerY) + 0.5;
    ctx.strokeStyle = theme.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(plot.left, y);
    ctx.lineTo(plot.right, y);
    ctx.stroke();
    ctx.setLineDash([]);
    axisPill(ctx, theme, formatPrice(yScale.invert(pointerY)), plot.right + 2, y, width - plot.right - 4, theme.crosshairFill, '#fff');
  }
  ctx.font = `600 11px ${theme.font}`;
  const textWidth = ctx.measureText(timeLabel).width + 14;
  const x = xScale.map(index);
  const left = Math.min(Math.max(x - textWidth / 2, plot.left), plot.right - textWidth);
  ctx.fillStyle = theme.crosshairFill;
  roundRect(ctx, left, height - 24, textWidth, 20, 4);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(timeLabel, left + textWidth / 2, height - 14);
  ctx.restore();
}

/**
 * A rounded label in the price-axis gutter, vertically centered on `y`.
 * @param {CanvasRenderingContext2D} ctx
 * @param {import('../StockChart.js').ChartTheme} theme
 * @param {string} text
 * @param {number} left
 * @param {number} y
 * @param {number} maxWidth
 * @param {string} fill
 * @param {string} textColor
 */
function axisPill(ctx, theme, text, left, y, maxWidth, fill, textColor) {
  ctx.save();
  ctx.font = `600 11px ${theme.font}`;
  const w = Math.min(maxWidth, ctx.measureText(text).width + 12);
  ctx.fillStyle = fill;
  roundRect(ctx, left, y - 10, w, 20, 4);
  ctx.fill();
  ctx.fillStyle = textColor;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + 6, y + 0.5);
  ctx.restore();
}

/**
 * Add a rounded rectangle path (and begin a new path first).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} w
 * @param {number} h
 * @param {number} r Corner radius.
 */
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Volume bars scaled to the largest bar in view, colored by each bar's direction.
 * @param {RenderEnv} env
 * @param {Rect} rect Volume area below the price plot.
 */
export function drawVolume({ ctx, xScale, points, theme }, rect) {
  const [i0, i1] = visibleBars(xScale, points.length);
  let max = 0;
  for (let i = i0; i <= i1; i++) if (points[i].v > max) max = points[i].v;
  if (!max) return;
  const step = Math.abs(xScale.map(1) - xScale.map(0));
  const barWidth = Math.max(1, Math.min(12, step * 0.7));
  const height = rect.bottom - rect.top;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.left - 1, rect.top, rect.right - rect.left + 2, height);
  ctx.clip();
  for (let i = i0; i <= i1; i++) {
    const p = points[i];
    const barHeight = Math.max(1, (p.v / max) * height);
    ctx.globalAlpha = 0.5;
    ctx.fillStyle = p.c >= p.o ? theme.up : theme.down;
    ctx.fillRect(xScale.map(i) - barWidth / 2, rect.bottom - barHeight, barWidth, barHeight);
  }
  ctx.restore();
}

/**
 * Scrub cursor: vertical line, time label above the plot and a dot on the close.
 * @param {RenderEnv} env
 * @param {number} index Hovered bar index.
 * @param {string} color Dot color (matches the price line).
 * @param {string} label Time label text.
 */
export function drawCrosshair({ ctx, plot, xScale, yScale, points, theme, width }, index, color, label) {
  const point = points[index];
  const x = Math.round(xScale.map(index)) + 0.5;
  const y = yScale.map(point.c);
  ctx.save();
  ctx.strokeStyle = theme.crosshair;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x, plot.top - 6);
  ctx.lineTo(x, plot.bottom);
  ctx.stroke();

  ctx.font = `500 12px ${theme.font}`;
  ctx.fillStyle = theme.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const textWidth = ctx.measureText(label).width;
  const labelX = Math.min(Math.max(x - textWidth / 2, 2), width - textWidth - 2);
  ctx.fillText(label, labelX, plot.top - 12);

  ctx.beginPath();
  ctx.arc(x, y, 5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = theme.background;
  ctx.stroke();
  ctx.restore();
}

/**
 * Centered status text.
 * @param {RenderEnv} env
 * @param {string} text
 */
export function drawMessage({ ctx, width, height, theme }, text) {
  ctx.save();
  ctx.fillStyle = theme.text;
  ctx.font = `13px ${theme.font}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, width / 2, height / 2);
  ctx.restore();
}
