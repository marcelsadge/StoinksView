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

/** Tickers the home page chart can switch between (the toggle next to its title), default first. */
export const HOME_SYMBOLS = ['SPY', 'BTCUSD'];
/** Ticker shown on the home page chart until the user picks another one of {@link HOME_SYMBOLS}. */
export const HOME_SYMBOL = HOME_SYMBOLS[0];

/**
 * A chart indicator the user can switch on from the Indicators panel, drawn on every chart (home
 * and stock pages) while it's on. Two types:
 * - `moving_averages`: each line is a simple moving average of daily closes over `period` trading days.
 * - `macro_series`: one line of an economic series loaded from the server (`source`), shifted later
 *   in time by the chosen offset (`periods`, where `days` is the shift) and scaled to fit the price
 *   range on screen (its units aren't prices).
 * - `std_dev_channel`: a least-squares trend line through the daily closes of the chosen period
 *   (`periods`, picked in the panel and saved in `indicatorSettings`), with lines every half standard
 *   deviation of the closes around it out to ±4. Each line's `sigma` is its distance in deviations.
 * - `rsi_pane`: not drawn on the price; a separate panel under the chart (see RsiPane) shows the
 *   `period`-bar RSI of the chart's bars and its `maPeriod`-bar moving average.
 * - `weekly_band`: two moving averages of weekly closes (each line's `average` is `sma` or `ema`
 *   over `period` weeks) with the space between them filled in `fillColor`, e.g. the Bull Market
 *   Support Band. The current week counts with its close so far, so the lines move day by day.
 * @typedef {object} IndicatorPreset
 * @property {string} id Stable id, saved in the `indicators` state.
 * @property {'moving_averages' | 'macro_series' | 'std_dev_channel' | 'rsi_pane' | 'weekly_band'} type
 * @property {string} name Shown in the Indicators panel.
 * @property {string} description One line under the name.
 * @property {Array<{ label: string, color: string, period?: number }>} lines Legend label, color, and
 *   for moving averages the length in trading days.
 * @property {'global-m2'} [source] `macro_series`: which series, see {@link MACRO_SERIES}.
 * @property {Array<{ id: string, label: string, days: number }>} [periods] Choices shown as buttons in the
 *   panel and saved in `indicatorSettings`: the lookback for `std_dev_channel`, the forward shift
 *   for `macro_series`.
 * @property {string} [defaultPeriod] Id of the choice used until one is picked.
 * @property {string} [periodsLabel] Caption in front of the choice buttons.
 * @property {(label: string) => string} [periodTitle] Tooltip of a choice button.
 * @property {string} [halfColor] `std_dev_channel`: color of the dashed half-deviation lines.
 * @property {number} [period] `rsi_pane`: RSI length in bars.
 * @property {number} [maPeriod] `rsi_pane`: length of the RSI's moving average in bars.
 * @property {string} [fillColor] `weekly_band`: color of the shading between the two lines.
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
    id: 'global-m2',
    type: 'macro_series',
    name: 'Global M2',
    description: 'M2 money supply of 18 major economies in USD, shifted forward by the chosen offset. Scaled to fit the chart.',
    source: 'global-m2',
    periods: [
      { id: '0W', label: '0W', days: 0 },
      { id: '8W', label: '8W', days: 8 * 7 },
      { id: '12W', label: '12W', days: 12 * 7 },
      { id: '16W', label: '16W', days: 16 * 7 },
    ],
    defaultPeriod: '12W',
    periodsLabel: 'Offset',
    periodTitle: (label) => (label === '0W' ? 'No offset' : `Shift the series ${label} forward`),
    lines: [{ label: 'Global M2', color: '#2962FF' }],
  },
  {
    id: 'std-dev-channel',
    type: 'std_dev_channel',
    name: 'Standard Deviation Channel',
    description: 'Linear regression trend of daily closes over the chosen period, with lines every half standard deviation out to ±4.',
    periods: [
      { id: '1M', label: '1M', days: 30 },
      { id: '1Y', label: '1Y', days: 365 },
      { id: '2Y', label: '2Y', days: 730 },
      { id: '5Y', label: '5Y', days: 1826 },
    ],
    defaultPeriod: '1Y',
    periodsLabel: 'Data',
    periodTitle: (label) => `Fit to the last ${label} of daily closes`,
    halfColor: '#6B7280',
    lines: [
      { sigma: 0, label: 'Trend', color: '#E6E8EA' },
      { sigma: 1, label: '±1σ', color: '#FF9800' },
      { sigma: 2, label: '±2σ', color: '#4CAF50' },
      { sigma: 3, label: '±3σ', color: '#26C6DA' },
      { sigma: 4, label: '±4σ', color: '#F23645' },
    ],
  },
  {
    id: 'rsi',
    type: 'rsi_pane',
    name: 'Relative Strength Index',
    description: '14-bar RSI of the chart in a panel under the range buttons, with its 14-bar average. Above 70 is overbought, below 30 oversold.',
    period: 14,
    maPeriod: 14,
    lines: [
      { label: 'RSI 14', color: '#A970FF' },
      { label: 'MA 14', color: '#FFD60A' },
    ],
  },
  {
    id: 'bull-market-support-band',
    type: 'weekly_band',
    name: 'Bull Market Support Band',
    description: '20-week simple and 21-week exponential moving averages of weekly closes, with the band between them shaded.',
    fillColor: '#FF9800',
    lines: [
      { average: 'sma', period: 20, label: '20W SMA', color: '#F23645' },
      { average: 'ema', period: 21, label: '21W EMA', color: '#22AB94' },
    ],
  },
];

/**
 * The chosen period of a preset with `periods` (the standard deviation channel's lookback, Global
 * M2's offset), or its default when none (or an unknown one) is saved.
 * @param {IndicatorPreset} preset
 * @param {Record<string, { period?: string }>} [settings] The store's `indicatorSettings`.
 * @returns {{ id: string, label: string, days: number } | null} Null for presets without periods.
 */
export function indicatorPeriod(preset, settings = {}) {
  if (!preset.periods) return null;
  const chosen = settings[preset.id]?.period;
  return preset.periods.find((p) => p.id === chosen) ?? preset.periods.find((p) => p.id === preset.defaultPeriod) ?? preset.periods[0];
}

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

/** Symbols in the watchlist of a first-time visitor. */
export const DEFAULT_WATCHLIST = ['MSFT', 'AMZN', 'GOOGL', 'META', 'NFLX', 'AMD', 'SPY', 'QQQ'];

/** How often visible pages re-request prices. */
export const REFRESH_INTERVAL_MS = 60_000;

/** Colors handed to overlays that don't specify one (kept clear of the green/red price colors). */
export const OVERLAY_PALETTE = ['#F5A623', '#4FC3F7', '#C792EA', '#FFD54F', '#F06292', '#4DB6AC', '#B0BEC5'];
