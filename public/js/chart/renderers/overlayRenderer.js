import { readableTextColor, toRgba } from '../colors.js';

/**
 * Draws resolved overlays (see overlays.js). Zones and band fills go *behind* the price
 * (drawOverlayBackground); lines, markers and labels go on top (drawOverlayForeground).
 */

/** @typedef {import('../StockChart.js').RenderEnv} RenderEnv */
/** @typedef {import('../overlays.js').ResolvedOverlay} ResolvedOverlay */

/**
 * Draw price zones, time zones and Bollinger band fills behind the price.
 * @param {RenderEnv} env
 * @param {ResolvedOverlay[]} overlays
 */
export function drawOverlayBackground(env, overlays) {
  const { ctx, plot, xScale, yScale } = env;
  for (const o of overlays) {
    if (o.kind === 'hzone') {
      const top = yScale.map(o.high);
      const bottom = yScale.map(o.low);
      ctx.fillStyle = toRgba(o.color, 0.12);
      ctx.fillRect(plot.left, top, plot.width, bottom - top);
      ctx.strokeStyle = toRgba(o.color, 0.45);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plot.left, Math.round(top) + 0.5);
      ctx.lineTo(plot.right, Math.round(top) + 0.5);
      ctx.moveTo(plot.left, Math.round(bottom) + 0.5);
      ctx.lineTo(plot.right, Math.round(bottom) + 0.5);
      ctx.stroke();
    } else if (o.kind === 'vzone') {
      const left = xScale.map(o.i0);
      const right = xScale.map(o.i1);
      ctx.fillStyle = toRgba(o.color, 0.13);
      ctx.fillRect(left, plot.top, Math.max(2, right - left), plot.height);
    } else if (o.kind === 'band') {
      fillBetween(env, o.upper, o.lower, toRgba(o.color, 0.08));
    } else if (o.kind === 'fill') {
      fillBetween(env, o.upper, o.lower, toRgba(o.color, o.opacity ?? 0.25));
    }
  }
}

/**
 * Draw lines, bands, trend lines and paths (clipped to the plot), then their labels, price tags
 * and markers (unclipped, so they stay readable at the edges).
 * @param {RenderEnv} env
 * @param {ResolvedOverlay[]} overlays
 */
export function drawOverlayForeground(env, overlays) {
  const { ctx, plot, xScale, yScale } = env;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.left - 2, plot.top - 2, plot.width + 4, plot.height + 4);
  ctx.clip();
  for (const o of overlays) {
    switch (o.kind) {
      case 'line':
        strokeValues(env, o.values, o.opacity == null ? o.color : toRgba(o.color, o.opacity), o.width ?? 1.6, o.dash ?? []);
        break;
      case 'band':
        strokeValues(env, o.upper, o.color, 1.2, []);
        strokeValues(env, o.lower, o.color, 1.2, []);
        strokeValues(env, o.middle, o.color, 1, [4, 4]);
        break;
      case 'hline': {
        const y = Math.round(yScale.map(o.price)) + 0.5;
        strokeLine(ctx, plot.left, y, plot.right, y, o.color, 1.3, o.dash);
        break;
      }
      case 'segment': {
        const [x0, y0, x1, y1] = segmentEnds(env, o);
        strokeLine(ctx, x0, y0, x1, y1, o.color, 1.8, []);
        dot(ctx, xScale.map(o.i0), yScale.map(o.p0), 3, o.color, env.theme.background);
        dot(ctx, xScale.map(o.i1), yScale.map(o.p1), 3, o.color, env.theme.background);
        break;
      }
      case 'path':
        strokePoints(env, o.pts, o.color, 2, o.dash ?? []);
        break;
      default:
        break;
    }
  }
  ctx.restore();

  for (const o of overlays) {
    switch (o.kind) {
      case 'line':
        if (o.endLabels) lineEndLabels(env, o);
        break;
      case 'hline': {
        const text = o.label ? `${o.label} ${env.formatPrice(o.price)}` : env.formatPrice(o.price);
        priceTag(env, yScale.map(o.price), text, o.color);
        break;
      }
      case 'hzone':
        if (o.label) textLabel(env, plot.left + 6, yScale.map(o.high) + 14, o.label, o.color, 'left');
        break;
      case 'vzone':
        if (o.label) textLabel(env, Math.max(plot.left, xScale.map(o.i0)) + 6, plot.top + 14, o.label, o.color, 'left');
        break;
      case 'segment':
        if (o.label) {
          const [, , x1, y1] = segmentEnds(env, o);
          textLabel(env, x1 - 4, y1 - 8, o.label, o.color, 'right');
        }
        break;
      case 'path':
        if (o.label && o.pts.length) {
          const lastPoint = o.pts[o.pts.length - 1];
          textLabel(env, xScale.map(lastPoint.i) - 4, yScale.map(lastPoint.v) - 8, o.label, o.color, 'right');
        }
        break;
      case 'marker':
        drawMarker(env, o);
        break;
      default:
        break;
    }
  }
}

/**
 * Print a line's value just above its first and last points (left- and right-aligned), skipping an
 * end that's scrolled out of the plot or the price range.
 * @param {RenderEnv} env
 * @param {ResolvedOverlay} o A `line` overlay.
 */
function lineEndLabels(env, o) {
  const { xScale, yScale, plot } = env;
  const first = o.values.findIndex((v) => v != null);
  if (first < 0) return;
  let last = o.values.length - 1;
  while (o.values[last] == null) last--;
  // A line that starts before the bars on screen (fit: false) only gets its right-hand label.
  const ends = first === last || o.fit === false ? [[last, 'right']] : [[first, 'left'], [last, 'right']];
  for (const [i, align] of ends) {
    const x = xScale.map(i);
    const y = yScale.map(o.values[i]);
    if (x < plot.left - 1 || x > plot.right + 1 || y < plot.top || y > plot.bottom) continue;
    textLabel(env, align === 'left' ? x + 2 : x - 2, y - 5, env.formatPrice(o.values[i]), o.color, align);
  }
}

/**
 * Pixel endpoints of a trend line, extended to the plot's right edge when `extend` is set.
 * @param {RenderEnv} env
 * @param {ResolvedOverlay} o A `segment` overlay.
 * @returns {[number, number, number, number]} x0, y0, x1, y1.
 */
function segmentEnds({ xScale, yScale, plot }, o) {
  const x0 = xScale.map(o.i0);
  const y0 = yScale.map(o.p0);
  let x1 = xScale.map(o.i1);
  let y1 = yScale.map(o.p1);
  if (o.extend && x1 !== x0) {
    const slope = (y1 - y0) / (x1 - x0);
    y1 = y0 + slope * (plot.right - x0);
    x1 = plot.right;
  }
  return [x0, y0, x1, y1];
}

/**
 * Stroke a straight line between two pixel positions.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {string} color
 * @param {number} width Line width.
 * @param {number[] | undefined} dash Canvas line-dash pattern.
 */
function strokeLine(ctx, x0, y0, x1, y1, color, width, dash) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash ?? []);
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
  ctx.restore();
}

/**
 * Stroke one value per bar; null values break the line.
 * @param {RenderEnv} env
 * @param {(number | null)[]} values
 * @param {string} color
 * @param {number} width
 * @param {number[]} dash
 */
function strokeValues({ ctx, xScale, yScale }, values, color, width, dash) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.setLineDash(dash);
  ctx.beginPath();
  let drawing = false;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) {
      drawing = false;
      continue;
    }
    const x = xScale.map(i);
    const y = yScale.map(v);
    if (drawing) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    drawing = true;
  }
  ctx.stroke();
  ctx.restore();
}

/**
 * Stroke a free-form path through (bar index, price) points.
 * @param {RenderEnv} env
 * @param {Array<{ i: number, v: number }>} pts
 * @param {string} color
 * @param {number} width
 * @param {number[]} dash
 */
function strokePoints({ ctx, xScale, yScale }, pts, color, width, dash) {
  if (pts.length < 2) return;
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.setLineDash(dash);
  ctx.beginPath();
  pts.forEach((p, k) => {
    const x = xScale.map(p.i);
    const y = yScale.map(p.v);
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.restore();
}

/**
 * Fill the area between two value series (bars where either is null are skipped).
 * @param {RenderEnv} env
 * @param {(number | null)[]} upper
 * @param {(number | null)[]} lower
 * @param {string} fill Fill color.
 */
function fillBetween({ ctx, xScale, yScale }, upper, lower, fill) {
  const indexes = [];
  for (let i = 0; i < upper.length; i++) if (upper[i] != null && lower[i] != null) indexes.push(i);
  if (indexes.length < 2) return;
  ctx.save();
  ctx.beginPath();
  indexes.forEach((i, k) => {
    const x = xScale.map(i);
    const y = yScale.map(upper[i]);
    if (k === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  for (let k = indexes.length - 1; k >= 0; k--) ctx.lineTo(xScale.map(indexes[k]), yScale.map(lower[indexes[k]]));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

/**
 * Filled circle with a ring (the ring uses the background color to separate it from lines).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x
 * @param {number} y
 * @param {number} radius
 * @param {string} fill
 * @param {string} ring
 */
function dot(ctx, x, y, radius, fill, ring) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = ring;
  ctx.stroke();
}

/**
 * Add a rounded-rectangle path (call `fill` or `stroke` afterwards).
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} x Left.
 * @param {number} y Top.
 * @param {number} w Width.
 * @param {number} h Height.
 * @param {number} r Corner radius.
 */
function roundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/**
 * Pill-shaped price label on the right edge for horizontal lines.
 * @param {RenderEnv} env
 * @param {number} y Line position in pixels; nothing is drawn if it's off the plot.
 * @param {string} text
 * @param {string} color Pill color (text is black or white for contrast).
 */
function priceTag({ ctx, plot, theme }, y, text, color) {
  if (y < plot.top - 1 || y > plot.bottom + 1) return;
  ctx.save();
  ctx.font = `600 11px ${theme.font}`;
  const width = ctx.measureText(text).width + 12;
  const height = 18;
  const x = plot.right - width;
  const top = Math.min(Math.max(y - height / 2, plot.top - 4), plot.bottom - height + 4);
  roundedRect(ctx, x, top, width, height, 9);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.fillStyle = readableTextColor(color);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 6, top + height / 2 + 0.5);
  ctx.restore();
}

/**
 * Colored text with a background-colored outline, kept inside the canvas.
 * @param {RenderEnv} env
 * @param {number} x Anchor x.
 * @param {number} y Baseline y.
 * @param {string} text
 * @param {string} color
 * @param {'left' | 'right'} align Which side of the text `x` is on.
 */
function textLabel({ ctx, theme, width }, x, y, text, color, align) {
  ctx.save();
  ctx.font = `600 11px ${theme.font}`;
  const textWidth = ctx.measureText(text).width;
  let left = align === 'right' ? x - textWidth : x;
  left = Math.min(Math.max(left, 2), width - textWidth - 2);
  ctx.lineWidth = 3;
  ctx.strokeStyle = theme.background;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.strokeText(text, left, y);
  ctx.fillStyle = color;
  ctx.fillText(text, left, y);
  ctx.restore();
}

/**
 * A dot on the price with an optional text callout above or below it.
 * @param {RenderEnv} env
 * @param {ResolvedOverlay} marker A `marker` overlay.
 */
function drawMarker(env, marker) {
  const { ctx, xScale, yScale, plot, theme, width, height } = env;
  if (!Number.isFinite(marker.price)) return;
  const x = xScale.map(marker.i);
  const y = yScale.map(marker.price);
  if (x < plot.left - 1 || x > plot.right + 1) return;

  ctx.save();
  ctx.font = `600 11px ${theme.font}`;
  const text = marker.text || '';
  const boxWidth = ctx.measureText(text).width + 12;
  const boxHeight = 20;
  const above = marker.position !== 'below';
  const boxTop = Math.min(Math.max(above ? y - 14 - boxHeight : y + 14, 2), height - boxHeight - 2);
  const boxLeft = Math.min(Math.max(x - boxWidth / 2, 2), width - boxWidth - 2);

  if (text) {
    ctx.strokeStyle = marker.color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, above ? boxTop + boxHeight : boxTop);
    ctx.stroke();
    roundedRect(ctx, boxLeft, boxTop, boxWidth, boxHeight, 5);
    ctx.fillStyle = marker.color;
    ctx.fill();
    ctx.fillStyle = readableTextColor(marker.color);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, boxLeft + 6, boxTop + boxHeight / 2 + 0.5);
  }
  dot(ctx, x, y, 4, marker.color, theme.background);
  ctx.restore();
}
