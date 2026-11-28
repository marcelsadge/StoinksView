import { h } from '../dom.js';
import { MOVING_AVERAGE_TIMEFRAME, REFRESH_INTERVAL_MS, getTimeframe } from '../../config.js';
import { getTicker } from '../../data/tickers.js';
import { StockChart } from '../../chart/StockChart.js';
import { indicatorOverlaySpecs } from '../../chart/overlays.js';
import { RsiPane } from '../components/RsiPane.js';
import { summarizeSeries } from '../../services/marketData/seriesUtils.js';
import { loadMacroSeriesFor } from '../../services/macroData.js';
import {
  formatAxisPrice,
  formatAxisTime,
  formatChartTime,
  formatCompact,
  formatPrice,
} from '../../utils/format.js';
import { PriceHeader } from '../components/PriceHeader.js';
import { TimeframeBar } from '../components/TimeframeBar.js';
import { ChartControls } from '../components/ChartControls.js';
import { ChartStatus } from '../components/ChartStatus.js';
import { OverlayLegend } from '../components/OverlayLegend.js';
import { MovingAveragesPanel } from '../components/MovingAveragesPanel.js';
import { ListsPanel } from '../components/ListsPanel.js';
import { FullscreenChart } from '../components/FullscreenChart.js';
import { icon } from '../icons.js';

/** @typedef {import('../../services/marketData/seriesUtils.js').Series} Series */
/** @typedef {import('../../services/marketData/seriesUtils.js').SeriesSummary} SeriesSummary */
/** @typedef {import('../../services/marketData/seriesUtils.js').Quote} Quote */
/** @typedef {import('../../services/marketData/MarketDataService.js').StockStats} StockStats */
/** @typedef {import('../../services/marketData/MarketDataService.js').LiveUpdate} LiveUpdate */

/** The badge says "Real-time" while the last tick is younger than this. */
const LIVE_BADGE_WINDOW_MS = 90_000;
/** Labels of the Key statistics grid, in the order `#renderStats` fills them. */
const STAT_LABELS = ['Open', 'High today', 'Low today', 'Previous close', 'Volume', 'Avg. volume (30D)', '52 Week high', '52 Week low'];

/**
 * Stock detail page (#/stocks/:symbol). The chart only appears once real bars have loaded: until
 * then it shows a skeleton, and on failure an error with Retry. Real-time ticks then update the
 * price, the chart's newest bar, the stats and the moving averages in place. Everything the chart shows
 * comes from the store, so changes made by the AI assistant (through ChartController) appear here.
 */
export class StockPage {
  /** @type {Array<() => void>} Unsubscribe functions. */
  #offs = [];
  #timer = 0;
  /** Incremented per load, so responses to superseded requests are ignored. */
  #loadToken = 0;
  /** @type {AbortController | null} */
  #abort = null;
  /** @type {Series | null} Bars on screen. */
  #series = null;
  /** @type {SeriesSummary | null} */
  #summary = null;
  /** @type {Quote | null} */
  #quote = null;
  /** @type {StockStats | null} */
  #stats = null;
  /** Other timeframes are prefetched once, after the first successful load. */
  #prefetched = false;
  /** Set by unmount, so late responses don't touch the destroyed chart. */
  #unmounted = false;
  /** The latest background refresh failed (older data is still showing). */
  #refreshFailed = false;
  /** @type {FullscreenChart | null} Open fullscreen view, fed the same data as the page chart. */
  #fullscreen = null;

  /**
   * @param {object} deps
   * @param {string} deps.symbol Upper-case ticker from the route.
   * @param {import('../../core/Store.js').Store} deps.store Timeframe, chart type/options and overlays.
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {import('../../services/WatchlistService.js').WatchlistService} deps.watchlist
   * @param {import('../../chart/ChartController.js').ChartController} deps.controller Used for chart changes, like the AI.
   * @param {import('../components/IndicatorsSidebar.js').IndicatorsSidebar} [deps.indicatorsPanel] Stays usable beside the fullscreen chart.
   */
  constructor({ symbol, store, marketData, watchlist, controller, indicatorsPanel }) {
    this.symbol = symbol;
    this.store = store;
    this.marketData = marketData;
    this.watchlist = watchlist;
    this.controller = controller;
    this.indicatorsPanel = indicatorsPanel;
    this.info = getTicker(symbol);
  }

  /**
   * Render the page, subscribe to store changes and live ticks, start loading, and refresh every
   * {@link REFRESH_INTERVAL_MS} while the tab is visible.
   * @param {HTMLElement} root
   */
  mount(root) {
    const priceFormat = (value) => formatPrice(value, this.#series?.currency);
    this.header = new PriceHeader({ title: this.info.unknown ? this.symbol : this.info.name });
    this.header.setLoading(true);
    this.legend = new OverlayLegend({
      formatPrice: priceFormat,
      onRemove: (id) => this.controller.removeOverlay(id),
      onClear: () => this.controller.clearOverlays(),
    });
    this.chartHost = h('div', { class: 'chart-host' });
    this.sourceBadge = h('span', { class: 'data-badge', hidden: true });
    this.fullscreenButton = h('button', {
      class: 'chart-expand',
      type: 'button',
      title: 'Full screen chart',
      'aria-label': 'Open full screen chart',
      html: icon('expand', 16),
      onclick: () => this.#openFullscreen(),
    });
    this.chartFrame = h('div', { class: 'chart-frame' }, this.chartHost, this.sourceBadge, this.fullscreenButton);
    this.chartStatus = new ChartStatus(this.chartFrame, { onRetry: () => this.#loadSeries() });
    this.controls = new ChartControls({
      type: this.store.get('chartType'),
      options: this.store.get('chartOptions'),
      onTypeChange: (type) => this.controller.setChartType(type),
      onOptionsChange: (patch) => this.store.set({ chartOptions: { ...this.store.get('chartOptions'), ...patch } }),
    });
    this.timeframeBar = new TimeframeBar({
      active: this.store.get('timeframe'),
      onChange: (timeframe) => this.store.set({ timeframe }),
      onPreview: (timeframe) => this.marketData.warm(this.symbol, timeframe),
      trailing: this.controls.el,
    });
    this.chartSection = h('div', { class: 'chart-section' }, this.legend.el, this.chartFrame, this.timeframeBar.el);
    this.notFound = h('div', { class: 'page-message', hidden: true });
    this.statsGrid = h('div', { class: 'stats-grid' });
    this.movingAverages = new MovingAveragesPanel({ symbol: this.symbol, marketData: this.marketData });
    this.watchButton = h('button', { class: 'btn btn--outline btn--block', type: 'button', onclick: () => this.watchlist.toggle(this.symbol) });
    this.lists = new ListsPanel({
      watchlist: this.watchlist,
      marketData: this.marketData,
      onPreview: (symbol) => this.marketData.warm(symbol, this.store.get('timeframe')),
    });

    this.el = h(
      'div',
      { class: 'page page--stock', dataset: { trend: 'up' } },
      h(
        'div',
        { class: 'page__main' },
        this.header.el,
        this.notFound,
        this.chartSection,
        h('section', { class: 'section section--ma' }, this.movingAverages.el),
        this.#aboutSection(),
        h('section', { class: 'section' }, h('h2', { class: 'section__title' }, 'Key statistics'), this.statsGrid),
        h('p', { class: 'page-disclaimer' }, 'Market data from Yahoo Finance and TradingView; real-time where available. StoinksView is for analysis only, and nothing here is financial advice.'),
      ),
      h('aside', { class: 'page__side' }, h('div', { class: 'side-stack' }, this.watchButton, this.lists.el)),
    );
    root.append(this.el);

    this.chart = new StockChart(this.chartHost, { formatPrice: priceFormat });
    this.rsiPane = new RsiPane({ chart: this.chart, store: this.store });
    this.timeframeBar.el.after(this.rsiPane.el);
    this.chart.on('hover', (hover) => this.#onHover(hover));
    this.#applyChartSettings();
    this.#applyOverlays();
    this.#syncWatchButton();
    this.#renderStats(undefined);

    this.#offs.push(
      this.store.watch('timeframe', (timeframe) => {
        this.timeframeBar.setActive(timeframe);
        this.#fullscreen?.setTimeframe(timeframe);
        this.#loadSeries();
      }),
      this.store.watch('chartType', () => this.#applyChartSettings()),
      this.store.watch('chartOptions', () => this.#applyChartSettings()),
      this.store.watch('overlays', () => this.#applyOverlays()),
      this.store.watch('indicators', () => this.#applyOverlays()),
      this.store.watch('indicatorSettings', () => this.#applyOverlays()),
      this.watchlist.on('change', () => this.#syncWatchButton()),
      this.marketData.watch([this.symbol], (update) => this.#onLiveUpdate(update)),
      this.marketData.on('stream-status', () => this.#renderBadge()),
    );

    this.#loadSeries();
    this.#loadQuoteAndStats();
    this.movingAverages.load();
    this.#loadDailyHistory();
    this.#timer = window.setInterval(() => {
      if (document.hidden) return;
      this.#loadSeries({ background: true });
      this.#loadQuoteAndStats();
      this.movingAverages.load();
      this.#loadDailyHistory();
      this.#loadMacroSeries();
      this.lists.refresh();
    }, REFRESH_INTERVAL_MS);
  }

  /** Stop the refresh timer, cancel requests and unsubscribe. */
  unmount() {
    this.#unmounted = true;
    this.#fullscreen?.close();
    window.clearInterval(this.#timer);
    this.#abort?.abort();
    for (const off of this.#offs) off();
    this.rsiPane.destroy();
    this.chart.destroy();
    this.movingAverages.destroy();
    this.lists.destroy();
  }

  // ---- loading -----------------------------------------------------------------------------

  /**
   * Load bars for the current timeframe. Cached bars render immediately; otherwise the chart shows
   * the loading skeleton (first load) or dims under a progress bar (switching timeframe).
   * @param {object} [options]
   * @param {boolean} [options.background=false] Periodic refresh: no loading state, and a failure keeps the current chart.
   */
  async #loadSeries({ background = false } = {}) {
    const token = ++this.#loadToken;
    this.#abort?.abort(); // a newer request supersedes the previous one
    const abort = new AbortController();
    this.#abort = abort;
    const timeframe = this.store.get('timeframe');

    const cached = this.marketData.peekSeries(this.symbol, timeframe);
    if (cached) this.#show(cached); // prefetched: render immediately, then refresh if it's old
    else if (!background) this.chartStatus.set(this.#series ? 'refreshing' : 'loading');

    try {
      const series = await this.marketData.getSeries(this.symbol, timeframe, { signal: abort.signal });
      if (token !== this.#loadToken) return;
      this.#show(series);
      if (!this.#prefetched) {
        this.#prefetched = true;
        this.marketData.prefetch(this.symbol);
      }
    } catch (error) {
      if (token !== this.#loadToken || error?.name === 'AbortError') return;
      if (this.#series?.timeframe === timeframe) {
        // Keep showing the data we have; just note that the latest refresh failed.
        this.#refreshFailed = true;
        this.#renderBadge();
        return;
      }
      this.#showError(error);
    }
  }

  /** Load the quote (moving averages, position, extended hours) and the key statistics. Failures are quiet. */
  async #loadQuoteAndStats() {
    try {
      this.#applyQuote(await this.marketData.getQuote(this.symbol));
    } catch {
      // the chart area explains what went wrong
    }
    // After the quote, so the quote's (older) extended price can't overwrite this one.
    const [extended, futures] = await Promise.all([this.marketData.getExtended(this.symbol), this.marketData.getFutures(this.symbol)]);
    if (this.#unmounted) return;
    this.header.setExtended(extended);
    this.header.setFutures(futures);
    try {
      this.#stats = await this.marketData.getStats(this.symbol);
      this.#renderStats(this.#stats);
    } catch {
      if (!this.#stats) this.#renderStats(null);
    }
  }

  /**
   * Load the daily history the chart's moving-average indicators average over (shared with the
   * moving averages card through the market data cache). Failures are quiet: the lines just don't draw.
   */
  async #loadDailyHistory() {
    try {
      const daily = await this.marketData.getSeries(this.symbol, MOVING_AVERAGE_TIMEFRAME.id, { priority: 'low' });
      if (this.#unmounted) return;
      for (const chart of this.#charts()) chart.setDailyHistory(daily.points);
      this.#refreshLegendValues();
    } catch {
      // indicators stay hidden until a later refresh succeeds
    }
  }

  /**
   * Display loaded bars. Same timeframe and baseline → update points in place (keeps the hover);
   * otherwise re-render the chart.
   * @param {Series} series
   */
  #show(series) {
    const previous = this.#series;
    const sameView =
      previous?.timeframe === series.timeframe &&
      previous.previousClose === series.previousClose &&
      previous.session?.end === series.session?.end;
    this.#series = series;
    this.#summary = summarizeSeries(series);
    this.#refreshFailed = false;
    this.#setNotFound(null);
    if (!this.#summary) {
      this.chartStatus.set('error', { message: `No ${getTimeframe(series.timeframe).label} prices for ${this.symbol} right now.` });
      return;
    }
    if (sameView) for (const chart of this.#charts()) chart.updatePoints(series.points);
    else this.#renderSeries();
    this.#renderHeader();
    this.chartStatus.set('ready');
  }

  /**
   * Unknown symbol → "couldn't find" message instead of the chart; anything else → error state with
   * Retry (no Retry when the server isn't running).
   * @param {Error & { status?: number, code?: string }} error
   */
  #showError(error) {
    if (error.status === 404 || error.code === 'NOT_FOUND') {
      this.#setNotFound(`We couldn't find a stock with the symbol "${this.symbol}".`);
    } else {
      this.chartStatus.set('error', { message: error.message || "Couldn't load prices.", retryable: error.code !== 'NO_SERVER' });
    }
    if (!this.#summary) this.header.setSummary({ value: NaN, change: NaN, changePct: NaN, label: '' });
  }

  // ---- rendering ---------------------------------------------------------------------------

  /** Hand the bars, baseline and timeframe formatters to the chart. */
  #renderSeries() {
    const series = this.#series;
    const tf = getTimeframe(series.timeframe);
    const options = this.store.get('chartOptions');
    for (const chart of this.#charts()) {
      chart.setFormatters({
        formatTime: (t) => formatChartTime(t, tf.id),
        formatAxisTime: (t) => formatAxisTime(t, tf.id),
        formatAxisPrice: (value, step) => formatAxisPrice(value, step, series.currency),
      });
      chart.setData({
        points: series.points,
        reference: this.#summary.reference,
        showReference: tf.id === '1D' && options.showPreviousClose,
        xEnd: tf.id === '1D' ? series.session?.end ?? null : null,
      });
    }
    this.legend.setValues(this.chart.overlayValuesAt());
  }

  /** Price, change for the range, page trend color and source badge. */
  #renderHeader() {
    const tf = getTimeframe(this.#series.timeframe);
    this.header.setCurrency(this.#series.currency);
    if (this.info.unknown && this.#series.name) this.header.setTitle(this.#series.name);
    this.header.setSummary({
      value: this.#summary.last.c,
      change: this.#summary.change,
      changePct: this.#summary.changePct,
      label: tf.changeLabel,
    });
    this.el.dataset.trend = this.#summary.trend;
    this.#fullscreen?.setSummary({
      value: this.#summary.last.c,
      change: this.#summary.change,
      changePct: this.#summary.changePct,
      label: tf.changeLabel,
      reference: this.#summary.reference,
      trend: this.#summary.trend,
      currency: this.#series.currency,
    });
    this.#renderBadge();
  }

  /**
   * A tick arrived: update the quote-driven parts, and if it changed the series on screen, the
   * chart, header (with a flash), legend values and day statistics.
   * @param {LiveUpdate} update
   */
  #onLiveUpdate({ quote, timeframes }) {
    this.#applyQuote(quote);
    if (!this.#series || !timeframes.includes(this.#series.timeframe)) return;
    this.#series = this.marketData.peekSeries(this.symbol, this.#series.timeframe) ?? this.#series;
    const previous = this.#summary?.last.c;
    this.#summary = summarizeSeries(this.#series);
    for (const chart of this.#charts()) chart.updatePoints(this.#series.points);
    this.#renderHeader();
    this.header.flash(Math.sign(this.#summary.last.c - previous));
    this.#refreshLegendValues();
    if (this.#stats) {
      this.#stats = { ...this.#stats, high: quote.dayHigh ?? this.#stats.high, low: quote.dayLow ?? this.#stats.low, volume: quote.volume ?? this.#stats.volume };
      this.#renderStats(this.#stats);
    }
  }

  /**
   * Moving-average comparison price and extended-hours line.
   * @param {Quote | null} quote
   */
  #applyQuote(quote) {
    if (!quote) return;
    this.#quote = quote;
    this.movingAverages.setPrice(quote.price);
    this.header.setExtended(quote.extended);
  }

  /** Data source badge on the chart: "Real-time", "as of …", or "Simulated", plus "refresh failed". */
  #renderBadge() {
    const series = this.#series;
    if (!series) {
      this.sourceBadge.hidden = true;
      return;
    }
    this.sourceBadge.hidden = false;
    const live = series.source === 'live' && Date.now() - this.marketData.lastTickAt(this.symbol) < LIVE_BADGE_WINDOW_MS;
    this.sourceBadge.classList.toggle('is-live', live);
    // Rates and crypto come from TradingView (see server/tradingViewMarket.js), everything else from Yahoo.
    const provider = this.info.kind === 'rate' || this.info.kind === 'crypto' ? 'TradingView' : 'Yahoo Finance';
    let text;
    if (series.source !== 'live') text = 'Simulated prices (offline demo)';
    else if (live) text = `Real-time · ${provider}`;
    else {
      const asOf = this.#quote?.time ?? series.marketTime ?? series.points.at(-1)?.t;
      text = `${provider} · as of ${formatChartTime(asOf, '1W')}`;
    }
    if (this.#refreshFailed) text += ' · refresh failed';
    this.sourceBadge.textContent = text;
  }

  /** Apply the chart type and options from the store to the controls and the chart. */
  #applyChartSettings() {
    const type = this.store.get('chartType');
    const options = this.store.get('chartOptions');
    this.controls.update({ type, options });
    this.#fullscreen?.setControls({ type, options });
    for (const chart of this.#charts()) {
      chart.setType(type);
      chart.setOptions({ showVolume: options.showVolume, showGrid: options.showGrid });
    }
    if (this.#series && this.#summary) this.#renderSeries();
  }

  /** Show this symbol's overlays and the active indicators on the chart and in the legend. */
  #applyOverlays() {
    const specs = [...this.controller.overlaysFor(this.symbol), ...indicatorOverlaySpecs(this.store.get('indicators'), this.store.get('indicatorSettings'))];
    for (const chart of this.#charts()) chart.setOverlays(specs);
    this.legend.setOverlays(specs);
    this.legend.setValues(this.chart.overlayValuesAt());
    this.#fullscreen?.setOverlays(specs);
    this.#loadMacroSeries(specs);
  }

  /**
   * Load the economic series (e.g. Global M2) that the active indicators draw. Failures are quiet.
   * @param {import('../../chart/overlays.js').OverlaySpec[]} [specs] Defaults to the active indicators.
   */
  #loadMacroSeries(specs = indicatorOverlaySpecs(this.store.get('indicators'), this.store.get('indicatorSettings'))) {
    loadMacroSeriesFor(specs, (source, points) => {
      if (this.#unmounted) return;
      for (const chart of this.#charts()) chart.setMacroSeries(source, points);
      this.#refreshLegendValues();
    });
  }

  /** @returns {StockChart[]} The page chart, plus the fullscreen chart while it's open. */
  #charts() {
    return this.#fullscreen?.chart ? [this.chart, this.#fullscreen.chart] : [this.chart];
  }

  /** Update both legends' indicator values to the newest bar (unless that chart is being scrubbed). */
  #refreshLegendValues() {
    if (!this.chart.isHovering) this.legend.setValues(this.chart.overlayValuesAt());
    if (this.#fullscreen?.chart && !this.#fullscreen.chart.isHovering) this.#fullscreen.legend.setValues(this.#fullscreen.chart.overlayValuesAt());
  }

  /**
   * Open the zoomable fullscreen chart and give it everything the page chart has: bars, settings,
   * overlays, daily history and economic series. From then on every update goes to both charts.
   */
  #openFullscreen() {
    if (this.#fullscreen) return;
    const fullscreen = new FullscreenChart({
      symbol: this.symbol,
      name: this.#series?.name ?? (this.info.unknown ? this.symbol : this.info.name),
      timeframe: this.store.get('timeframe'),
      type: this.store.get('chartType'),
      options: this.store.get('chartOptions'),
      formatPrice: (value) => formatPrice(value, this.#series?.currency),
      onTimeframeChange: (timeframe) => this.store.set({ timeframe }),
      onTimeframePreview: (timeframe) => this.marketData.warm(this.symbol, timeframe),
      onTypeChange: (type) => this.controller.setChartType(type),
      onOptionsChange: (patch) => this.store.set({ chartOptions: { ...this.store.get('chartOptions'), ...patch } }),
      onRemoveOverlay: (id) => this.controller.removeOverlay(id),
      onClearOverlays: () => this.controller.clearOverlays(),
      indicatorsPanel: this.indicatorsPanel,
      store: this.store,
      onClose: () => {
        this.#fullscreen = null;
        if (!this.#unmounted) this.fullscreenButton.focus({ preventScroll: true });
      },
    });
    this.#fullscreen = fullscreen;
    fullscreen.open();
    const chart = fullscreen.chart;
    chart.setDailyHistory(this.chart.dailyPoints);
    for (const [source, points] of this.chart.macroSeries) chart.setMacroSeries(source, points);
    this.#applyChartSettings(); // type, options and (once loaded) the bars
    this.#applyOverlays();
    if (this.#series && this.#summary) this.#renderHeader();
  }

  /**
   * Chart scrub: preview the hovered bar's price and indicator values, or restore them.
   * @param {{ index: number, point: import('../../services/marketData/seriesUtils.js').Bar } | null} hover
   */
  #onHover(hover) {
    if (!hover || !this.#summary) {
      this.header.clearPreview();
      this.legend.setValues(this.chart.overlayValuesAt());
      return;
    }
    const reference = this.#summary.reference;
    const change = hover.point.c - reference;
    this.header.preview({ value: hover.point.c, change, changePct: reference ? (change / reference) * 100 : 0 });
    this.legend.setValues(this.chart.overlayValuesAt(hover.index));
  }

  /**
   * Replace the chart with a message, or bring the chart back.
   * @param {string | null} message Null shows the chart.
   */
  #setNotFound(message) {
    this.notFound.hidden = !message;
    this.notFound.textContent = message ?? '';
    this.chartSection.hidden = Boolean(message);
  }

  /** Watchlist button label. */
  #syncWatchButton() {
    this.watchButton.textContent = this.watchlist.has(this.symbol) ? 'Remove from Watchlist' : 'Add to Watchlist';
  }

  /**
   * Key statistics grid.
   * @param {StockStats | null | undefined} stats Values; `undefined` shows a loading skeleton; `null` shows "unavailable".
   */
  #renderStats(stats) {
    if (stats === null) {
      this.statsGrid.replaceChildren(h('p', { class: 'stats-unavailable' }, 'Statistics are unavailable right now.'));
      return;
    }
    const price = (value) => formatPrice(value, stats?.currency);
    const values = stats
      ? [
          price(stats.open),
          price(stats.high),
          price(stats.low),
          price(stats.previousClose),
          formatCompact(stats.volume),
          formatCompact(stats.avgVolume),
          price(stats.high52),
          price(stats.low52),
        ]
      : [];
    this.statsGrid.replaceChildren(
      ...STAT_LABELS.map((label, i) =>
        h(
          'div',
          { class: 'stat' },
          h('div', { class: 'stat__label' }, label),
          stats ? h('div', { class: 'stat__value' }, values[i]) : h('div', { class: 'stat__value skeleton-text' }, ' '),
        ),
      ),
    );
  }

  /** @returns {HTMLElement} "About" section from the ticker catalog. */
  #aboutSection() {
    const info = this.info;
    const facts = [
      ['Sector', info.sector],
      ['Headquarters', info.headquarters],
      [info.kind === 'etf' ? 'Inception' : 'Founded', info.founded],
    ].filter(([, value]) => value);
    return h(
      'section',
      { class: 'section' },
      h('h2', { class: 'section__title' }, 'About'),
      h('p', { class: 'about__text' }, info.description ?? `No company profile is available for ${this.symbol} yet.`),
      facts.length
        ? h(
            'div',
            { class: 'stats-grid' },
            facts.map(([label, value]) => h('div', { class: 'stat' }, h('div', { class: 'stat__label' }, label), h('div', { class: 'stat__value' }, String(value)))),
          )
        : null,
    );
  }
}
