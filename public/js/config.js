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
 * Look up a timeframe by id.
 * @param {string} id Timeframe id such as `1M`.
 * @returns {Timeframe} The match, or 1D for an unknown id.
 */
export function getTimeframe(id) {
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
 * 'simulated' = offline demo prices, only ever used when chosen explicitly in the Account menu.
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
