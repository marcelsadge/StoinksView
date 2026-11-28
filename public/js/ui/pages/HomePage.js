import { h, setTrendClass } from '../dom.js';
import { HOME_SYMBOL, HOME_SYMBOLS, MOVING_AVERAGE_TIMEFRAME, REFRESH_INTERVAL_MS, getTimeframe } from '../../config.js';
import { TICKERS, TICKER_SYMBOLS, getTicker } from '../../data/tickers.js';
import { StockChart } from '../../chart/StockChart.js';
import { indicatorOverlaySpecs } from '../../chart/overlays.js';
import { RsiPane } from '../components/RsiPane.js';
import { summarizeSeries } from '../../services/marketData/seriesUtils.js';
import { loadMacroSeriesFor } from '../../services/macroData.js';
import { formatAxisPrice, formatAxisTime, formatChartTime, formatPercent, formatPrice } from '../../utils/format.js';
import { PriceHeader } from '../components/PriceHeader.js';
import { TimeframeBar } from '../components/TimeframeBar.js';
import { ChartStatus } from '../components/ChartStatus.js';
import { ListsPanel } from '../components/ListsPanel.js';
import { OverlayLegend } from '../components/OverlayLegend.js';
import { FullscreenChart } from '../components/FullscreenChart.js';
import { icon } from '../icons.js';

/** @typedef {import('../../services/marketData/seriesUtils.js').Series} Series */
/** @typedef {import('../../services/marketData/seriesUtils.js').SeriesSummary} SeriesSummary */

/** Number of cards in "Top movers". */
const MOVER_COUNT = 6;

/**
 * Home (#/): a market overview chart (with the active indicators), top movers, and the
 * Watchlist card. A toggle at the right end of the title row switches the chart between the
 * {@link HOME_SYMBOLS} (SPY and Bitcoin); the choice is the store's `homeSymbol`. The chart only
 * renders once real bars have loaded, then follows real-time ticks.
 */
export class HomePage {
  /** @type {Array<() => void>} Unsubscribe functions. */
  #offs = [];
  #timer = 0;
  /** Incremented per load, so responses to superseded requests are ignored. */
  #token = 0;
  /** @type {AbortController | null} */
  #abort = null;
  /** @type {Series | null} Bars on screen. */
  #series = null;
  /** @type {SeriesSummary | null} */
  #summary = null;
  #unmounted = false;
  /** @type {(() => void) | null} Stops the live-tick subscription for the current symbol. */
  #liveOff = null;
  /** @type {FullscreenChart | null} Open fullscreen view, fed the same data as the page chart. */
  #fullscreen = null;

  /**
   * @param {object} deps
   * @param {import('../../core/Store.js').Store} deps.store Timeframe, indicators and `homeSymbol`.
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {import('../../services/WatchlistService.js').WatchlistService} deps.watchlist
   * @param {import('../../chart/ChartController.js').ChartController} [deps.controller] Chart type changes from the fullscreen view.
   * @param {import('../components/IndicatorsSidebar.js').IndicatorsSidebar} [deps.indicatorsPanel] Stays usable beside the fullscreen chart.
   */
  constructor({ store, marketData, watchlist, controller, indicatorsPanel }) {
    this.store = store;
    this.marketData = marketData;
    this.watchlist = watchlist;
    this.controller = controller;
    this.indicatorsPanel = indicatorsPanel;
    const saved = store.get('homeSymbol');
    this.symbol = HOME_SYMBOLS.includes(saved) ? saved : HOME_SYMBOL;
  }

  /**
   * Render the page, start loading the chart and movers, and refresh every
   * {@link REFRESH_INTERVAL_MS} while the tab is visible.
   * @param {HTMLElement} root
   */
  mount(root) {
    const warm = (symbol) => this.marketData.warm(symbol, this.store.get('timeframe'));
    // One switch at the right end of the title row: clicking anywhere on it flips to the other
    // symbol; the highlighted half shows which one is on the chart.
    this.symbolLabels = new Map(HOME_SYMBOLS.map((symbol) => [symbol, h('span', { class: 'symbol-toggle__option' }, symbol)]));
    this.symbolToggle = h(
      'button',
      {
        class: 'symbol-toggle',
        type: 'button',
        onclick: () => this.store.set({ homeSymbol: this.#otherSymbol() }),
        onpointerenter: () => warm(this.#otherSymbol()),
      },
      [...this.symbolLabels.values()],
    );
    this.header = new PriceHeader({ title: this.#title(), titleAccessory: this.symbolToggle });
    this.#syncSymbolToggle();
    this.header.setLoading(true);
    this.legend = new OverlayLegend({ formatPrice: (value) => formatPrice(value, this.#series?.currency), onRemove: () => {}, onClear: () => {} });
    this.chartHost = h('div', { class: 'chart-host' });
    this.fullscreenButton = h('button', {
      class: 'chart-expand',
      type: 'button',
      title: 'Full screen chart',
      'aria-label': 'Open full screen chart',
      html: icon('expand', 16),
      onclick: () => this.#openFullscreen(),
    });
    this.chartFrame = h('div', { class: 'chart-frame' }, this.chartHost, this.fullscreenButton);
    this.chartStatus = new ChartStatus(this.chartFrame, { onRetry: () => this.#loadSeries() });
    this.timeframeBar = new TimeframeBar({
      active: this.store.get('timeframe'),
      onChange: (timeframe) => this.store.set({ timeframe }),
      onPreview: (timeframe) => this.marketData.warm(this.symbol, timeframe),
    });
    this.moversGrid = h('div', { class: 'movers-grid' }, Array.from({ length: MOVER_COUNT }, () => h('div', { class: 'mover-card mover-card--skeleton' })));
    this.lists = new ListsPanel({ watchlist: this.watchlist, marketData: this.marketData, onPreview: warm });
    this.warm = warm;

    this.el = h(
      'div',
      { class: 'page page--home', dataset: { trend: 'up' } },
      h(
        'div',
        { class: 'page__main' },
        this.header.el,
        h('div', { class: 'chart-section' }, this.legend.el, this.chartFrame, this.timeframeBar.el),
        h(
          'section',
          { class: 'section' },
          h('h2', { class: 'section__title' }, 'Top movers'),
          h('p', { class: 'section__subtitle' }, 'Stocks making the biggest moves today.'),
          this.moversGrid,
        ),
        h('p', { class: 'page-disclaimer' }, 'Market data from Yahoo Finance and TradingView; real-time where available. StoinksView is for analysis only, and nothing here is financial advice.'),
      ),
      h('aside', { class: 'page__side' }, h('div', { class: 'side-stack' }, this.lists.el)),
    );
    root.append(this.el);

    this.chart = new StockChart(this.chartHost, { formatPrice: (value) => formatPrice(value, this.#series?.currency), formatAxisPrice });
    this.rsiPane = new RsiPane({ chart: this.chart, store: this.store });
    this.timeframeBar.el.after(this.rsiPane.el);
    this.chart.on('hover', (hover) => this.#onHover(hover));
    this.#applyIndicators();

    this.#offs.push(
      this.store.watch('timeframe', (timeframe) => {
        this.timeframeBar.setActive(timeframe);
        this.#fullscreen?.setTimeframe(timeframe);
        this.#loadSeries();
      }),
      this.store.watch('chartType', () => this.#applyFullscreenSettings()),
      this.store.watch('chartOptions', () => this.#applyFullscreenSettings()),
      this.store.watch('indicators', () => this.#applyIndicators()),
      this.store.watch('indicatorSettings', () => this.#applyIndicators()),
      this.store.watch('homeSymbol', (symbol) => this.#setSymbol(symbol)),
    );
    this.#watchLive();
    this.#loadSeries();
    this.#loadDailyHistory();
    this.#loadExtended();
    this.#loadMovers();
    this.#timer = window.setInterval(() => {
      if (document.hidden) return;
      this.#loadSeries({ background: true });
      this.#loadExtended();
      this.#loadDailyHistory();
      this.#loadMacroSeries();
      this.#loadMovers();
      this.lists.refresh();
    }, REFRESH_INTERVAL_MS);
  }

  /** Stop the refresh timer, cancel requests and unsubscribe. */
  unmount() {
    this.#unmounted = true;
    this.#fullscreen?.close();
    window.clearInterval(this.#timer);
    this.#abort?.abort();
    this.#liveOff?.();
    for (const off of this.#offs) off();
    this.rsiPane.destroy();
    this.chart.destroy();
    this.lists.destroy();
  }

  /**
   * Load bars for the current timeframe. Cached bars render immediately.
   * @param {object} [options]
   * @param {boolean} [options.background=false] Periodic refresh: no loading state, and a failure keeps the current chart.
   */
  async #loadSeries({ background = false } = {}) {
    const token = ++this.#token;
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    const timeframe = this.store.get('timeframe');

    const cached = this.marketData.peekSeries(this.symbol, timeframe);
    if (cached) this.#show(cached);
    else if (!background) this.chartStatus.set(this.#series ? 'refreshing' : 'loading');

    try {
      const series = await this.marketData.getSeries(this.symbol, timeframe, { signal: abort.signal });
      if (token !== this.#token) return;
      this.#show(series);
    } catch (error) {
      if (token !== this.#token || error?.name === 'AbortError') return;
      if (this.#series?.timeframe === timeframe) return; // keep the chart we have
      this.chartStatus.set('error', { message: error.message || "Couldn't load prices.", retryable: error.code !== 'NO_SERVER' });
      if (!this.#summary) this.header.setSummary({ value: NaN, change: NaN, changePct: NaN, label: '' });
    }
  }

  /** @returns {string} Header title, e.g. "Bitcoin (BTCUSD)". */
  #title() {
    const info = getTicker(this.symbol);
    return `${info.unknown ? this.symbol : info.name} (${this.symbol})`;
  }

  /** @returns {string} The home symbol that isn't on the chart (where a click on the switch goes). */
  #otherSymbol() {
    const i = HOME_SYMBOLS.indexOf(this.symbol);
    return HOME_SYMBOLS[(i + 1) % HOME_SYMBOLS.length];
  }

  /** Highlight the switch's half for the symbol on the chart and describe the click. */
  #syncSymbolToggle() {
    for (const [symbol, label] of this.symbolLabels) label.classList.toggle('is-active', symbol === this.symbol);
    const label = `Showing ${this.symbol}. Switch to ${this.#otherSymbol()}`;
    this.symbolToggle.title = label;
    this.symbolToggle.setAttribute('aria-label', label);
  }

  /** (Re)subscribe to real-time ticks for the symbol on the chart. */
  #watchLive() {
    this.#liveOff?.();
    this.#liveOff = this.marketData.watch([this.symbol], (update) => this.#onLiveUpdate(update));
  }

  /**
   * Switch the chart to another of the home symbols: new title, ticks, bars and indicator history.
   * @param {string} symbol
   */
  #setSymbol(symbol) {
    if (!HOME_SYMBOLS.includes(symbol) || symbol === this.symbol) return;
    this.#fullscreen?.close(); // it shows the old symbol's name
    this.symbol = symbol;
    this.#series = null;
    this.#summary = null;
    this.header.setTitle(this.#title());
    this.header.setExtended(null);
    this.header.setFutures(null);
    this.header.setLoading(true);
    this.#syncSymbolToggle();
    this.chart.setDailyHistory([]);
    this.#watchLive();
    this.#loadSeries();
    this.#loadDailyHistory();
    this.#loadExtended();
  }

  /** Pre-market / after-hours and 24/7 futures prices next to the header price; nothing when unavailable. */
  async #loadExtended() {
    const symbol = this.symbol;
    const [extended, futures] = await Promise.all([this.marketData.getExtended(symbol), this.marketData.getFutures(symbol)]);
    if (this.#unmounted || symbol !== this.symbol) return;
    this.header.setExtended(extended);
    this.header.setFutures(futures);
  }

  /** Daily history for the moving-average indicators. Failures are quiet. */
  async #loadDailyHistory() {
    const symbol = this.symbol;
    try {
      const daily = await this.marketData.getSeries(symbol, MOVING_AVERAGE_TIMEFRAME.id, { priority: 'low' });
      if (this.#unmounted || symbol !== this.symbol) return;
      for (const chart of this.#charts()) chart.setDailyHistory(daily.points);
      this.#refreshLegendValues();
    } catch {
      // indicators stay hidden until a later refresh succeeds
    }
  }

  /**
   * Display loaded bars. Same timeframe and baseline → update points in place; otherwise re-render.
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
    if (!this.#summary) {
      this.chartStatus.set('error', { message: `No ${getTimeframe(series.timeframe).label} prices for ${this.symbol} right now.` });
      return;
    }
    if (sameView) for (const chart of this.#charts()) chart.updatePoints(series.points);
    else this.#renderSeries(this.#charts());
    this.#refreshLegendValues();
    this.#renderHeader();
    this.chartStatus.set('ready');
  }

  /**
   * Hand the bars, baseline and timeframe formatters to charts.
   * @param {StockChart[]} charts
   */
  #renderSeries(charts) {
    const series = this.#series;
    const tf = getTimeframe(series.timeframe);
    for (const chart of charts) {
      chart.setFormatters({
        formatTime: (t) => formatChartTime(t, tf.id),
        formatAxisTime: (t) => formatAxisTime(t, tf.id),
        formatAxisPrice: (value, step) => formatAxisPrice(value, step, series.currency),
      });
      chart.setData({
        points: series.points,
        reference: this.#summary.reference,
        showReference: tf.id === '1D',
        xEnd: tf.id === '1D' ? series.session?.end ?? null : null,
      });
    }
  }

  /** Price and change for the range; sets the page's up/down color. */
  #renderHeader() {
    const label = getTimeframe(this.#series.timeframe).changeLabel;
    this.header.setCurrency(this.#series.currency);
    this.header.setSummary({
      value: this.#summary.last.c,
      change: this.#summary.change,
      changePct: this.#summary.changePct,
      label,
    });
    this.el.dataset.trend = this.#summary.trend;
    this.#fullscreen?.setSummary({
      value: this.#summary.last.c,
      change: this.#summary.change,
      changePct: this.#summary.changePct,
      label,
      reference: this.#summary.reference,
      trend: this.#summary.trend,
      currency: this.#series.currency,
    });
  }

  /** @returns {StockChart[]} The page chart, plus the fullscreen chart while it's open. */
  #charts() {
    return this.#fullscreen?.chart ? [this.chart, this.#fullscreen.chart] : [this.chart];
  }

  /** Update both legends' indicator values to the newest bar (unless that chart is being scrubbed). */
  #refreshLegendValues() {
    if (!this.chart.isHovering) this.legend.setValues(this.chart.overlayValuesAt());
    const full = this.#fullscreen?.chart;
    if (full && !full.isHovering) this.#fullscreen.legend.setValues(full.overlayValuesAt());
  }

  /**
   * Chart type and options from the store, for the fullscreen chart (the home chart keeps its
   * default look; the fullscreen view has the type and option controls).
   */
  #applyFullscreenSettings() {
    const full = this.#fullscreen;
    if (!full?.chart) return;
    const type = this.store.get('chartType');
    const options = this.store.get('chartOptions');
    full.setControls({ type, options });
    full.chart.setType(type);
    full.chart.setOptions({ showVolume: options.showVolume, showGrid: options.showGrid });
  }

  /**
   * Open the zoomable fullscreen chart and give it everything the page chart has: bars, indicators,
   * daily history and economic series. From then on every update goes to both charts.
   */
  #openFullscreen() {
    if (this.#fullscreen) return;
    const info = getTicker(this.symbol);
    const fullscreen = new FullscreenChart({
      symbol: this.symbol,
      name: this.#series?.name ?? (info.unknown ? this.symbol : info.name),
      timeframe: this.store.get('timeframe'),
      type: this.store.get('chartType'),
      options: this.store.get('chartOptions'),
      formatPrice: (value) => formatPrice(value, this.#series?.currency),
      onTimeframeChange: (timeframe) => this.store.set({ timeframe }),
      onTimeframePreview: (timeframe) => this.marketData.warm(this.symbol, timeframe),
      onTypeChange: (type) => (this.controller ? this.controller.setChartType(type) : this.store.set({ chartType: type })),
      onOptionsChange: (patch) => this.store.set({ chartOptions: { ...this.store.get('chartOptions'), ...patch } }),
      // The home chart only shows indicators (toggled in the Indicators panel), no drawn overlays.
      onRemoveOverlay: () => {},
      onClearOverlays: () => {},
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
    this.#applyFullscreenSettings();
    this.#applyIndicators();
    if (this.#series && this.#summary) {
      this.#renderSeries([chart]);
      this.#renderHeader();
      this.#refreshLegendValues();
    }
  }

  /**
   * A tick arrived: refresh the chart and header if it changed the series on screen.
   * @param {import('../../services/marketData/MarketDataService.js').LiveUpdate} update
   */
  #onLiveUpdate({ quote, timeframes }) {
    if (quote.symbol && quote.symbol !== this.symbol) return; // a tick for the symbol we just left
    this.header.setExtended(quote.extended);
    if (!this.#series || !timeframes.includes(this.#series.timeframe)) return;
    this.#series = this.marketData.peekSeries(this.symbol, this.#series.timeframe) ?? this.#series;
    const previous = this.#summary?.last.c;
    this.#summary = summarizeSeries(this.#series);
    for (const chart of this.#charts()) chart.updatePoints(this.#series.points);
    this.#renderHeader();
    this.header.flash(Math.sign(this.#summary.last.c - previous));
    this.#refreshLegendValues();
  }

  /** Draw the indicators switched on in the Indicators panel. */
  #applyIndicators() {
    const specs = indicatorOverlaySpecs(this.store.get('indicators'), this.store.get('indicatorSettings'));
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

  /** "Top movers": catalog stocks with the largest absolute change today, from one batched quote request. */
  async #loadMovers() {
    const symbols = TICKER_SYMBOLS.filter((symbol) => TICKERS[symbol].kind === 'stock');
    // All of these resolve from a single batched request.
    const results = await Promise.allSettled(symbols.map((symbol) => this.marketData.getQuote(symbol)));
    const quotes = results.filter((r) => r.status === 'fulfilled' && Number.isFinite(r.value?.changePct)).map((r) => r.value);
    if (!quotes.length) {
      const reason = results.find((r) => r.status === 'rejected')?.reason?.message ?? 'No quotes available.';
      this.moversGrid.replaceChildren(h('p', { class: 'stats-unavailable' }, `Top movers are unavailable: ${reason}`));
      return;
    }
    quotes.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
    this.moversGrid.replaceChildren(
      ...quotes.slice(0, MOVER_COUNT).map((quote) => {
        const change = h('div', { class: 'mover-card__change' }, formatPercent(quote.changePct));
        setTrendClass(change, quote.change);
        return h(
          'a',
          { class: 'mover-card', href: `#/stocks/${encodeURIComponent(quote.symbol)}`, onpointerenter: () => this.warm(quote.symbol) },
          h('div', { class: 'mover-card__name' }, getTicker(quote.symbol).name),
          h('div', { class: 'mover-card__symbol' }, quote.symbol),
          h('div', { class: 'mover-card__price' }, formatPrice(quote.price, quote.currency)),
          change,
        );
      }),
    );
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
}
