import { CHART_TYPES, TIMEFRAME_IDS } from '../../config.js';
import { INDICATOR_KINDS, LINE_STYLES } from '../../chart/overlays.js';

/**
 * The chart tools exposed to the model. Each tool is a thin, well-described wrapper around a
 * ChartController method; descriptions matter because they are all the model knows about them.
 */

/** Description shared by every time argument. */
const TIME_HINT = 'ISO 8601 UTC time (e.g. "2026-11-24" or "2026-11-24T15:30Z") or one of: first, last, high, low';
/** Shared JSON Schema fragments for common optional arguments. */
const color = { type: 'string', description: 'Optional CSS color, e.g. "#4FC3F7" or "orange".' };
const label = { type: 'string', description: 'Optional short label shown on the chart.' };
const style = { type: 'string', enum: LINE_STYLES, description: 'Line style (default dashed for levels, solid for series).' };

/**
 * Register the 15 chart tools: two read-only (`get_chart_state`, `get_price_data`), four for
 * navigation and display, seven that add overlays, and two that remove them.
 * @param {import('./ToolRegistry.js').ToolRegistry} registry Registry to add the tools to.
 * @param {import('../../chart/ChartController.js').ChartController} controller Carries out every tool.
 */
export function registerChartTools(registry, controller) {
  registry
    .register({
      name: 'get_chart_state',
      description:
        'Get the current chart: symbol, timeframe, chart type, price summary (last, change, range high/low) and every overlay with its id.',
      parameters: { type: 'object', properties: {} },
      mutates: false,
      handler: () => controller.describe(),
    })
    .register({
      name: 'get_price_data',
      description:
        'Get OHLCV bars for the visible chart, downsampled to at most max_points. Call this before drawing anything that depends on actual prices (support/resistance, highs/lows, forecasts).',
      parameters: {
        type: 'object',
        properties: {
          max_points: { type: 'integer', minimum: 10, maximum: 300, description: 'Maximum bars to return (default 60).' },
        },
      },
      mutates: false,
      handler: ({ max_points }) => controller.getPriceData(max_points ?? 60),
      summarize: (a) => (a.max_points ? `${a.max_points} bars` : ''),
    })
    .register({
      name: 'set_symbol',
      description: 'Open the chart for a ticker symbol (e.g. TSLA, NVDA, SPY). Overlays are kept per symbol.',
      parameters: {
        type: 'object',
        properties: { symbol: { type: 'string', description: 'Ticker symbol.' } },
        required: ['symbol'],
      },
      handler: ({ symbol }) => controller.setSymbol(symbol),
      summarize: (a) => String(a.symbol ?? '').toUpperCase(),
    })
    .register({
      name: 'set_timeframe',
      description: 'Change the chart range. 1D uses 5-minute bars, 1W 30-minute, 1M hourly, 3M/YTD/1Y daily, 5Y weekly, MAX monthly.',
      parameters: {
        type: 'object',
        properties: { timeframe: { type: 'string', enum: TIMEFRAME_IDS } },
        required: ['timeframe'],
      },
      handler: ({ timeframe }) => controller.setTimeframe(timeframe),
      summarize: (a) => a.timeframe ?? '',
    })
    .register({
      name: 'set_chart_type',
      description: 'Switch between a line chart, an area chart and candlesticks.',
      parameters: {
        type: 'object',
        properties: { type: { type: 'string', enum: CHART_TYPES } },
        required: ['type'],
      },
      handler: ({ type }) => controller.setChartType(type),
      summarize: (a) => a.type ?? '',
    })
    .register({
      name: 'set_chart_options',
      description: 'Toggle chart furniture: volume bars, the price/time axes with grid lines, and the dotted previous-close line (1D only).',
      parameters: {
        type: 'object',
        properties: {
          show_volume: { type: 'boolean' },
          show_grid: { type: 'boolean', description: 'Show price and time axes with grid lines.' },
          show_previous_close: { type: 'boolean' },
        },
      },
      handler: (args) => controller.setChartOptions(args),
      summarize: (a) =>
        Object.entries(a)
          .map(([k, v]) => `${k.replace('show_', '')}=${v ? 'on' : 'off'}`)
          .join(' '),
    })
    .register({
      name: 'add_indicator',
      description:
        'Overlay a technical indicator computed from the visible bars: sma/ema (moving averages), bollinger (bands), vwap, or linear_regression (trend line of best fit). Periods count bars of the current timeframe.',
      parameters: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: INDICATOR_KINDS },
          period: { type: 'integer', minimum: 2, maximum: 500, description: 'Lookback in bars for sma, ema and bollinger (default 20).' },
          std_dev: { type: 'number', minimum: 0.5, maximum: 5, description: 'Band width in standard deviations for bollinger (default 2).' },
          color,
          label,
        },
        required: ['kind'],
      },
      handler: ({ kind, ...params }) => controller.addOverlay('indicator', { kind, ...params }),
      summarize: (a) => `${String(a.kind ?? '').toUpperCase()}${a.period ? ` ${a.period}` : ''}`,
    })
    .register({
      name: 'add_price_line',
      description: 'Draw a horizontal line at a price, e.g. support, resistance, a target or a stop level.',
      parameters: {
        type: 'object',
        properties: { price: { type: 'number' }, label, color, style },
        required: ['price'],
      },
      handler: (args) => controller.addOverlay('price_line', args),
      summarize: (a) => `${a.label ? `${a.label} ` : ''}@ ${a.price}`,
    })
    .register({
      name: 'highlight_price_range',
      description: 'Shade a horizontal band between two prices (e.g. a buy zone or a consolidation range).',
      parameters: {
        type: 'object',
        properties: { low: { type: 'number' }, high: { type: 'number' }, label, color },
        required: ['low', 'high'],
      },
      handler: (args) => controller.addOverlay('price_zone', args),
      summarize: (a) => `${a.low}–${a.high}`,
    })
    .register({
      name: 'highlight_time_range',
      description: 'Shade a vertical band between two times (e.g. an earnings week or a selloff).',
      parameters: {
        type: 'object',
        properties: {
          start: { type: 'string', description: TIME_HINT },
          end: { type: 'string', description: TIME_HINT },
          label,
          color,
        },
        required: ['start', 'end'],
      },
      handler: (args) => controller.addOverlay('time_zone', args),
      summarize: (a) => `${a.start} → ${a.end}`,
    })
    .register({
      name: 'add_marker',
      description: 'Pin a labeled marker on the price at a given time (e.g. "Earnings", "Breakout", "All-time high").',
      parameters: {
        type: 'object',
        properties: {
          time: { type: 'string', description: TIME_HINT },
          text: { type: 'string', description: 'Short marker text (≤ 60 characters).' },
          price: { type: 'number', description: 'Optional price to pin to; defaults to that bar\'s close.' },
          position: { type: 'string', enum: ['above', 'below'] },
          color,
        },
        required: ['time', 'text'],
      },
      handler: (args) => controller.addOverlay('marker', args),
      summarize: (a) => `“${a.text ?? ''}” @ ${a.time}`,
    })
    .register({
      name: 'draw_trendline',
      description: 'Draw a straight line between two (time, price) points, optionally extended to the right edge.',
      parameters: {
        type: 'object',
        properties: {
          start_time: { type: 'string', description: TIME_HINT },
          start_price: { type: 'number' },
          end_time: { type: 'string', description: TIME_HINT },
          end_price: { type: 'number' },
          extend: { type: 'boolean', description: 'Extend the line to the right edge of the chart.' },
          label,
          color,
        },
        required: ['start_time', 'start_price', 'end_time', 'end_price'],
      },
      handler: (args) => controller.addOverlay('trendline', args),
      summarize: (a) => `${a.start_price} → ${a.end_price}`,
    })
    .register({
      name: 'plot_series',
      description:
        'Draw your own line from data points: a forecast/projection, a hypothetical scenario, or any computed signal. Points may extend into the future; the chart widens to fit them.',
      parameters: {
        type: 'object',
        properties: {
          label: { type: 'string', description: 'Name shown at the end of the line.' },
          points: {
            type: 'array',
            description: 'Points in time order (2–1000).',
            items: {
              type: 'object',
              properties: { time: { type: 'string', description: TIME_HINT }, value: { type: 'number' } },
              required: ['time', 'value'],
            },
          },
          color,
          style,
        },
        required: ['label', 'points'],
      },
      handler: (args) => controller.addOverlay('series', args),
      summarize: (a) => `${a.label ?? ''} (${Array.isArray(a.points) ? a.points.length : 0} pts)`,
    })
    .register({
      name: 'remove_overlay',
      description: 'Remove one overlay by id (ids come from get_chart_state or from the add_* results).',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string' } },
        required: ['id'],
      },
      handler: ({ id }) => controller.removeOverlay(id),
      summarize: (a) => a.id ?? '',
    })
    .register({
      name: 'clear_overlays',
      description: 'Remove every overlay from the current symbol\'s chart.',
      parameters: { type: 'object', properties: {} },
      handler: () => controller.clearOverlays(),
    });
}
