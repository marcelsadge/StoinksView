import { useEffect, useRef, useState } from 'react';
import { INDICATOR_PRESETS } from '../../config.js';
import { rsi, smaOfSeries } from '../../chart/indicators.js';
import { toRgba } from '../../chart/colors.js';
import { useStoreValue } from '../../app/hooks.js';

/** @typedef {import('../../chart/StockChart.js').StockChart} StockChart */
/** @typedef {import('../../chart/StockChart.js').ChartFrame} ChartFrame */

const PRESET = INDICATOR_PRESETS.find((p) => p.type === 'rsi_pane');
const OVERBOUGHT = 70;
const OVERSOLD = 30;
const PAD_TOP = 8;
const PAD_BOTTOM = 8;

/**
 * Relative Strength Index panel shown under a chart while the "Relative Strength Index" indicator is
 * on. It follows the chart it's attached to: same bars, same x positions (including a fullscreen
 * chart's zoom and pan) and the same hover position, redrawing after every frame of that chart.
 *
 * Draws the RSI line, its moving average, the 30–70 band with dashed 30/50/70 lines, and fills where
 * the RSI is overbought (above 70, purple) or oversold (below 30, orange-red). The RSI line is purple
 * and its moving average yellow (colors from the preset in config.js).
 * @param {{ chart: StockChart | null }} props The chart to follow.
 */
export function RsiPane({ chart }) {
  const visible = useStoreValue('indicators').includes(PRESET.id);
  const rootRef = useRef(null);
  const canvasRef = useRef(null);
  const [legend, setLegend] = useState({ rsi: '', ma: '' });

  useEffect(() => {
    if (!visible || !chart) return undefined;
    /** @type {ChartFrame | null} */
    let frame = null;
    const render = () => {
      if (!canvasRef.current?.isConnected) return;
      const next = drawRsiPane(canvasRef.current, chart, frame);
      setLegend((prev) => (prev.rsi === next.rsi && prev.ma === next.ma ? prev : next));
    };
    const off = chart.on('frame', (next) => {
      frame = next;
      render();
    });
    const observer = new ResizeObserver(render);
    observer.observe(rootRef.current);
    chart.requestRender(); // get a frame now rather than at the chart's next change
    return () => {
      off();
      observer.disconnect();
    };
  }, [visible, chart]);

  return (
    <div className="rsi-pane" hidden={!visible} ref={rootRef}>
      <div className="rsi-pane__legend">
        <span className="rsi-pane__title">{`RSI ${PRESET.period}`}</span>
        <span className="rsi-pane__value" style={{ color: PRESET.lines[0].color }}>
          {legend.rsi}
        </span>
        <span className="rsi-pane__title">{`MA ${PRESET.maPeriod}`}</span>
        <span className="rsi-pane__value rsi-pane__value--ma" style={{ color: PRESET.lines[1].color }}>
          {legend.ma}
        </span>
      </div>
      <canvas className="rsi-pane__canvas" ref={canvasRef} />
    </div>
  );
}

/**
 * Draw the pane for one chart frame.
 * @param {HTMLCanvasElement} canvas Resized to its CSS size here.
 * @param {StockChart} chart
 * @param {ChartFrame | null} frame The chart's latest frame.
 * @returns {{ rsi: string, ma: string }} Legend values at the hovered (or newest) bar.
 */
function drawRsiPane(canvas, chart, frame) {
  const ctx = canvas.getContext('2d');
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.floor(rect.width));
  const height = Math.max(1, Math.floor(rect.height));
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const theme = chart.theme;
  if (!frame || frame.points.length === 0) return { rsi: '', ma: '' };

  // Line up with the chart even if the two canvases don't start at the same x.
  const offset = chart.canvas.getBoundingClientRect().left - rect.left;
  const left = frame.plot.left + offset;
  const right = frame.plot.right + offset;
  const gutter = frame.width + offset - right > 30; // the chart has a price axis: put labels there
  const top = PAD_TOP;
  const bottom = height - PAD_BOTTOM;
  const y = (v) => bottom - (v / 100) * (bottom - top);
  const x = (i) => frame.xScale.map(i) + offset;

  const closes = frame.points.map((p) => p.c);
  const values = rsi(closes, PRESET.period);
  const average = smaOfSeries(values, PRESET.maPeriod);
  const up = PRESET.lines[0].color;
  const down = theme.down;

  // Band and guide lines.
  ctx.fillStyle = toRgba(up, 0.05);
  ctx.fillRect(left, y(OVERBOUGHT), right - left, y(OVERSOLD) - y(OVERBOUGHT));
  for (const level of [OVERBOUGHT, 50, OVERSOLD]) {
    const ly = Math.round(y(level)) + 0.5;
    ctx.save();
    ctx.strokeStyle = level === 50 ? toRgba(theme.reference, 0.6) : theme.reference;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(left, ly);
    ctx.lineTo(right, ly);
    ctx.stroke();
    ctx.restore();
  }

  ctx.save();
  ctx.beginPath();
  ctx.rect(left - 1, 0, right - left + 2, height);
  ctx.clip();
  // Overbought and oversold fills between the line and the 70 / 30 level.
  fillBeyond(ctx, values, x, y, OVERBOUGHT, top, toRgba(up, 0.35));
  fillBeyond(ctx, values, x, y, OVERSOLD, bottom, toRgba(down, 0.35));
  strokeSeries(ctx, average, x, y, PRESET.lines[1].color, 1.2);
  strokeSeries(ctx, values, x, y, up, 1.5);

  const hover = frame.hoverIndex;
  if (hover != null) {
    const hx = Math.round(x(hover)) + 0.5;
    ctx.strokeStyle = theme.crosshair;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(hx, 0);
    ctx.lineTo(hx, height);
    ctx.stroke();
    if (values[hover] != null) {
      ctx.beginPath();
      ctx.arc(x(hover), y(values[hover]), 3.5, 0, Math.PI * 2);
      ctx.fillStyle = up;
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = theme.background;
      ctx.stroke();
    }
  }
  ctx.restore();

  // Level labels and, with a price axis, value tags on it.
  ctx.font = `500 11px ${theme.font}`;
  ctx.textBaseline = 'middle';
  for (const level of [OVERBOUGHT, 50, OVERSOLD]) {
    const text = String(level);
    if (gutter) {
      ctx.textAlign = 'left';
      ctx.fillStyle = theme.text;
      ctx.fillText(text, right + 8, y(level));
    } else {
      ctx.textAlign = 'right';
      ctx.lineWidth = 3;
      ctx.strokeStyle = theme.background;
      ctx.strokeText(text, right - 2, y(level) - 7);
      ctx.fillStyle = theme.text;
      ctx.fillText(text, right - 2, y(level) - 7);
    }
  }

  const index = hover ?? lastIndex(values);
  const shownRsi = values[index];
  const shownMa = average[index];
  if (gutter) {
    const last = lastIndex(values);
    const tags = [
      [average[last], PRESET.lines[1].color],
      [values[last], up],
    ].filter(([v]) => v != null);
    for (const [v, color] of tags) valueTag(ctx, right + 4, y(v), v.toFixed(2), color, theme, height);
  }
  return { rsi: shownRsi == null ? '—' : shownRsi.toFixed(2), ma: shownMa == null ? '—' : shownMa.toFixed(2) };
}

/**
 * @param {(number | null)[]} values
 * @returns {number} Index of the last non-null value (or the last index).
 */
function lastIndex(values) {
  for (let i = values.length - 1; i >= 0; i--) if (values[i] != null) return i;
  return values.length - 1;
}

/**
 * Stroke a series; nulls break the line.
 * @param {CanvasRenderingContext2D} ctx
 * @param {(number | null)[]} values
 * @param {(i: number) => number} x
 * @param {(v: number) => number} y
 * @param {string} color
 * @param {number} width
 */
function strokeSeries(ctx, values, x, y, color, width) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  let drawing = false;
  values.forEach((v, i) => {
    if (v == null) {
      drawing = false;
      return;
    }
    if (drawing) ctx.lineTo(x(i), y(v));
    else ctx.moveTo(x(i), y(v));
    drawing = true;
  });
  ctx.stroke();
  ctx.restore();
}

/**
 * Fill between the series and a level, only on the far side of it (towards `edge`, the top for
 * overbought or the bottom for oversold).
 * @param {CanvasRenderingContext2D} ctx
 * @param {(number | null)[]} values
 * @param {(i: number) => number} x
 * @param {(v: number) => number} y
 * @param {number} level RSI level, e.g. 70.
 * @param {number} edge Pixel y of the side to fill towards.
 * @param {string} fill
 */
function fillBeyond(ctx, values, x, y, level, edge, fill) {
  const ly = y(level);
  ctx.save();
  ctx.beginPath();
  ctx.rect(-1e4, Math.min(ly, edge), 2e4, Math.abs(edge - ly));
  ctx.clip();
  ctx.fillStyle = fill;
  let start = -1;
  const close = (end) => {
    ctx.beginPath();
    ctx.moveTo(x(start), ly);
    for (let i = start; i <= end; i++) ctx.lineTo(x(i), y(values[i]));
    ctx.lineTo(x(end), ly);
    ctx.closePath();
    ctx.fill();
  };
  values.forEach((v, i) => {
    if (v != null && start < 0) start = i;
    if (v == null && start >= 0) {
      close(i - 1);
      start = -1;
    }
  });
  if (start >= 0) close(values.length - 1);
  ctx.restore();
}

/**
 * Value pill on the price axis.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} left
 * @param {number} cy Center y.
 * @param {string} text
 * @param {string} color
 * @param {import('../../chart/StockChart.js').ChartTheme} theme
 * @param {number} height Canvas height, to keep the pill inside.
 */
function valueTag(ctx, left, cy, text, color, theme, height) {
  ctx.save();
  ctx.font = `600 11px ${theme.font}`;
  const w = ctx.measureText(text).width + 10;
  const h = 16;
  const top = Math.min(Math.max(cy - h / 2, 0), height - h);
  ctx.fillStyle = color;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(left, top, w, h, 3);
  else ctx.rect(left, top, w, h);
  ctx.fill();
  ctx.fillStyle = '#000000';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, left + 5, top + h / 2 + 0.5);
  ctx.restore();
}
