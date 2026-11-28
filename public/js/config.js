/**
 * App-wide constants. Anything you might want to tune without touching logic lives here.
 */

/**
 * Chart timeframes. Ids mirror Robinhood's range buttons; `range`/`interval` follow the
 * Yahoo Finance chart API used by the live data source.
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
export const TIMEFRAME_IDS = TIMEFRAMES.map((t) => t.id);
export const DEFAULT_TIMEFRAME = '1D';

export function getTimeframe(id) {
  return TIMEFRAMES.find((t) => t.id === id) ?? TIMEFRAMES[0];
}

export const CHART_TYPES = ['line', 'area', 'candlestick'];
export const DEFAULT_CHART_OPTIONS = Object.freeze({ showVolume: false, showPreviousClose: true, showGrid: false });

/** US equities trade on Eastern time; all session math uses this zone. */
export const MARKET_TIMEZONE = 'America/New_York';

/**
 * 'live' = real prices from Yahoo Finance (needs the Node server for bars and quotes);
 * 'simulated' = offline demo prices, only ever used when chosen explicitly in the Account menu.
 */
export const MARKET_DATA_MODES = ['live', 'simulated'];
export const DEFAULT_MARKET_DATA_MODE = 'live';

/** Yahoo Finance's public real-time streamer. The browser connects directly; ticks are protobuf. */
export const PRICE_STREAM_URL = 'wss://streamer.finance.yahoo.com/?version=2';

/** Timeframes loaded in the background once a stock page has rendered, so switching is instant. */
export const PREFETCH_TIMEFRAMES = ['1W', '1M', '3M', '1Y'];

/** Paper-trading defaults. */
export const STARTING_CASH = 10_000;
export const SEED_POSITIONS = [
  { symbol: 'AAPL', shares: 12 },
  { symbol: 'NVDA', shares: 25 },
  { symbol: 'TSLA', shares: 4 },
];
export const DEFAULT_WATCHLIST = ['MSFT', 'AMZN', 'GOOGL', 'META', 'NFLX', 'AMD', 'SPY', 'QQQ'];

/** How often visible pages re-request prices. */
export const REFRESH_INTERVAL_MS = 60_000;

/** Colors handed to overlays that don't specify one (kept clear of the green/red price colors). */
export const OVERLAY_PALETTE = ['#F5A623', '#4FC3F7', '#C792EA', '#FFD54F', '#F06292', '#4DB6AC', '#B0BEC5'];
