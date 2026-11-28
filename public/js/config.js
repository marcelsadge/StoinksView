/**
 * App-wide constants. Anything you might want to tune without touching logic lives here.
 */

/**
 * One chart range button and how its data is fetched.
 * @typedef {object} Timeframe
 * @property {string} id Stable id used in state and URLs: `1D`, `1W`, `1M`, `3M`, `YTD`, `1Y`, `5Y`, `MAX`.
 * @property {string} label Button text.
 * @property {string} changeLabel Shown next to the price change, e.g. "Past week".
 * @property {string} range Yahoo chart `range` parameter, e.g. `5d`.
 * @property {string} interval Yahoo chart `interval` (bar size), e.g. `30m`.
 * @property {string} barLabel Human-readable bar size, used in AI prompts.
 * @property {boolean} intraday True when bars are shorter than a day.
 */

/** @typedef {'line' | 'area' | 'candlestick'} ChartType */

/** @typedef {'live' | 'simulated'} MarketDataMode */

/**
 * Chart timeframes. Ids mirror Robinhood's range buttons; `range`/`interval` follow the
 * Yahoo Finance chart API used by the live data source.
 * @type {Timeframe[]}
 */
export const TIMEFRAMES = [
  { id: '1D', label: '1D', changeLabel: 'Today', range: '1d', interval: '5m', barLabel: '5-minute bars', intraday: true },
  { id: '1W', label: '1W', changeLabel: 'Past week', range: '5d', interval: '30m', barLabel: '30-minute bars', intraday: true },
  { id: '1M', label: '1M', changeLabel: 'Past month', range: '1mo', interval: '60m', barLabel: '1-hour bars', intraday: true },
  { id: '3M', label: '3M', changeLabel: 'Past 3 months', range: '3mo', interval: '1d', barLabel: 'daily bars', intraday: false },
  { id: 'YTD', label: 'YTD', changeLabel: 'Year to date', range: 'ytd', interval: '1d', barLabel: 'daily bars', intraday: false },
  { id: '1Y', label: '1Y', changeLabel: 'Past year', range: '1y', interval: '1d', barLabel: 'daily bars', intraday: false },
  { id: '5Y', label: '5Y', changeLabel: 'Past 5 years', range: '5y', interval: '1wk', barLabel: 'weekly bars', intraday: false },
  { id: 'MAX', label: 'MAX', changeLabel: 'All time', range: 'max', interval: '1mo', barLabel: 'monthly bars', intraday: false },
];
/** Every timeframe id, in button order. */
export const TIMEFRAME_IDS = TIMEFRAMES.map((t) => t.id);
export const DEFAULT_TIMEFRAME = '1D';

/**
 * Ten years of daily bars: the history moving averages are computed from, for the stock page's
 * moving-average card and the chart indicators (so their lines cover the 5Y chart too). It has no
 * range button, so it isn't in {@link TIMEFRAMES}, but it loads and caches like any timeframe.
 * @type {Timeframe}
 */
export const MOVING_AVERAGE_TIMEFRAME = {
  id: '10Y',
  label: '10Y',
  changeLabel: 'Past 10 years',
  range: '10y',
  interval: '1d',
  barLabel: 'daily bars',
  intraday: false,
};

/** Moving average lengths (in trading days) shown on every stock page. */
export const MOVING_AVERAGE_PERIODS = [50, 100, 200, 350];

/** Ticker shown on the home page chart. */
export const HOME_SYMBOL = 'SPY';

/**
 * A chart indicator the user can switch on from the Indicators panel, drawn on every chart (home
 * and stock pages) while it's on. Two types:
 * - `moving_averages`: each line is a simple moving average of daily closes over `period` trading days.
 * - `macro_series`: one line of an economic series loaded from the server (`source`), shifted
 *   `offsetDays` later in time and scaled to fit the price range on screen (its units aren't prices).
 * @typedef {object} IndicatorPreset
 * @property {string} id Stable id, saved in the `indicators` state.
 * @property {'moving_averages' | 'macro_series'} type
 * @property {string} name Shown in the Indicators panel.
 * @property {string} description One line under the name.
 * @property {Array<{ label: string, color: string, period?: number }>} lines Legend label, color, and
 *   for moving averages the length in trading days.
 * @property {'global-m2'} [source] `macro_series`: which series, see {@link MACRO_SERIES}.
 * @property {number} [offsetDays] `macro_series`: how far the series is shifted forward.
 */

/** @type {IndicatorPreset[]} */
export const INDICATOR_PRESETS = [
  {
    id: 'moving-averages',
    type: 'moving_averages',
    name: '50, 100, 200, 350 Day Moving Averages',
    description: 'Simple moving averages of daily closing prices.',
    lines: [
      { period: 50, label: '50D', color: '#4FC3F7' },
      { period: 100, label: '100D', color: '#FFD54F' },
      { period: 200, label: '200D', color: '#C792EA' },
      { period: 350, label: '350D', color: '#F06292' },
    ],
  },
  {
    id: 'global-m2-12w',
    type: 'macro_series',
    name: 'Global M2 (12 Week Offset)',
    description: 'M2 money supply of 18 major economies in USD, shifted 12 weeks forward. Scaled to fit the chart.',
    source: 'global-m2',
    offsetDays: 12 * 7,
    lines: [{ label: 'Global M2 (12W)', color: '#4DB6AC' }],
  },
];

/**
 * Economic series the server provides for `macro_series` indicators.
 * @type {Record<string, { url: string, refreshMs: number }>}
 */
export const MACRO_SERIES = {
  'global-m2': { url: '/api/macro/global-m2', refreshMs: 60 * 60 * 1000 },
};

/** Every indicator preset id. */
export const INDICATOR_IDS = INDICATOR_PRESETS.map((p) => p.id);

/**
 * Look up a timeframe by id.
 * @param {string} id Timeframe id such as `1M` (or the hidden moving-average timeframe's id).
 * @returns {Timeframe} The match, or 1D for an unknown id.
 */
export function getTimeframe(id) {
  if (id === MOVING_AVERAGE_TIMEFRAME.id) return MOVING_AVERAGE_TIMEFRAME;
  return TIMEFRAMES.find((t) => t.id === id) ?? TIMEFRAMES[0];
}

/** @type {ChartType[]} */
export const CHART_TYPES = ['line', 'area', 'candlestick'];

/**
 * Display toggles for the price chart.
 * @typedef {object} ChartOptions
 * @property {boolean} showVolume Draw volume bars under the price.
 * @property {boolean} showPreviousClose Draw the dotted previous-close line on 1D.
 * @property {boolean} showGrid Draw grid lines with price and time axes.
 */

/** @type {Readonly<ChartOptions>} */
export const DEFAULT_CHART_OPTIONS = Object.freeze({ showVolume: false, showPreviousClose: true, showGrid: false });

/** US equities trade on Eastern time; all session math uses this zone. */
export const MARKET_TIMEZONE = 'America/New_York';

/**
 * 'live' = real prices from Yahoo Finance (needs the Node server for bars and quotes);
 * 'simulated' = offline demo prices, only ever used when chosen explicitly in the Settings menu.
 */
/** @type {MarketDataMode[]} */
export const MARKET_DATA_MODES = ['live', 'simulated'];
/** @type {MarketDataMode} */
export const DEFAULT_MARKET_DATA_MODE = 'live';

/** Yahoo Finance's public real-time streamer. The browser connects directly; ticks are protobuf. */
export const PRICE_STREAM_URL = 'wss://streamer.finance.yahoo.com/?version=2';

/** Timeframes loaded in the background once a stock page has rendered, so switching is instant. */
export const PREFETCH_TIMEFRAMES = ['1W', '1M', '3M', '1Y'];

/** Paper-trading cash for a fresh portfolio, in USD. */
export const STARTING_CASH = 10_000;
/**
 * Starter holdings bought at current prices the first time the portfolio is created.
 * @type {{ symbol: string, shares: number }[]}
 */
export const SEED_POSITIONS = [
  { symbol: 'AAPL', shares: 12 },
  { symbol: 'NVDA', shares: 25 },
  { symbol: 'TSLA', shares: 4 },
];
/** Symbols in the watchlist of a first-time visitor. */
export const DEFAULT_WATCHLIST = ['MSFT', 'AMZN', 'GOOGL', 'META', 'NFLX', 'AMD', 'SPY', 'QQQ'];

/** How often visible pages re-request prices. */
export const REFRESH_INTERVAL_MS = 60_000;

/** Colors handed to overlays that don't specify one (kept clear of the green/red price colors). */
export const OVERLAY_PALETTE = ['#F5A623', '#4FC3F7', '#C792EA', '#FFD54F', '#F06292', '#4DB6AC', '#B0BEC5'];
