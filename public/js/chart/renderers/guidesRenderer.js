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
 * Volume bars scaled to the largest bar, colored by each bar's direction.
 * @param {RenderEnv} env
 * @param {Rect} rect Volume area below the price plot.
 */
export function drawVolume({ ctx, xScale, points, theme, hoverIndex }, rect) {
  let max = 0;
  for (const p of points) if (p.v > max) max = p.v;
  if (!max) return;
  const step = Math.abs(xScale.map(1) - xScale.map(0));
  const barWidth = Math.max(1, Math.min(12, step * 0.7));
  const height = rect.bottom - rect.top;
  ctx.save();
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const barHeight = Math.max(1, (p.v / max) * height);
    ctx.globalAlpha = hoverIndex != null && i > hoverIndex ? 0.2 : 0.5;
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
