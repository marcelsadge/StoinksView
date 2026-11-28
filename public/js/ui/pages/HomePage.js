import { h, setTrendClass } from '../dom.js';
import { REFRESH_INTERVAL_MS, getTimeframe } from '../../config.js';
import { TICKERS, TICKER_SYMBOLS, getTicker } from '../../data/tickers.js';
import { StockChart } from '../../chart/StockChart.js';
import { formatAxisPrice, formatAxisTime, formatChartTime, formatPercent, formatPrice } from '../../utils/format.js';
import { PriceHeader } from '../components/PriceHeader.js';
import { TimeframeBar } from '../components/TimeframeBar.js';
import { ChartStatus } from '../components/ChartStatus.js';
import { ListsPanel } from '../components/ListsPanel.js';

/** @typedef {import('../../services/PortfolioService.js').ValueSeries} ValueSeries */

/** Number of cards in "Top movers". */
const MOVER_COUNT = 6;

/**
 * Home (#/): portfolio value + chart, buying power, top movers, and the Stocks/Watchlist card.
 * The portfolio chart only renders once every position's real prices have loaded; the value then
 * follows real-time ticks.
 */
export class HomePage {
  /** @type {Array<() => void>} Unsubscribe functions. */
  #offs = [];
  #timer = 0;
  /** Incremented per load, so responses to superseded requests are ignored. */
  #token = 0;
  /** @type {AbortController | null} */
  #abort = null;
  /** @type {(ValueSeries & { timeframe: string }) | null} Portfolio value on screen. */
  #valueSeries = null;
  /** Stops following the holdings' ticks. */
  #unwatch = () => {};

  /**
   * @param {object} deps
   * @param {import('../../core/Store.js').Store} deps.store Timeframe.
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {import('../../services/PortfolioService.js').PortfolioService} deps.portfolio
   * @param {import('../../services/WatchlistService.js').WatchlistService} deps.watchlist
   */
  constructor({ store, marketData, portfolio, watchlist }) {
    this.store = store;
    this.marketData = marketData;
    this.portfolio = portfolio;
    this.watchlist = watchlist;
  }

  /**
   * Render the page, start loading the portfolio and movers, and refresh every
   * {@link REFRESH_INTERVAL_MS} while the tab is visible.
   * @param {HTMLElement} root
   */
  mount(root) {
    const warm = (symbol) => this.marketData.warm(symbol, this.store.get('timeframe'));
    this.header = new PriceHeader();
    this.header.setLoading(true);
    this.chartHost = h('div', { class: 'chart-host' });
    this.chartFrame = h('div', { class: 'chart-frame' }, this.chartHost);
    this.chartStatus = new ChartStatus(this.chartFrame, { onRetry: () => this.#loadPortfolio() });
    this.timeframeBar = new TimeframeBar({
      active: this.store.get('timeframe'),
      onChange: (timeframe) => this.store.set({ timeframe }),
      onPreview: (timeframe) => this.portfolio.positions().forEach((p) => this.marketData.warm(p.symbol, timeframe)),
    });
    this.cashEl = h('span', { class: 'buying-power__value' });
    this.moversGrid = h('div', { class: 'movers-grid' }, Array.from({ length: MOVER_COUNT }, () => h('div', { class: 'mover-card mover-card--skeleton' })));
    this.lists = new ListsPanel({ portfolio: this.portfolio, watchlist: this.watchlist, marketData: this.marketData, onPreview: warm });
    this.warm = warm;

    this.el = h(
      'div',
      { class: 'page page--home', dataset: { trend: 'up' } },
      h(
        'div',
        { class: 'page__main' },
        this.header.el,
        h('div', { class: 'chart-section' }, this.chartFrame, this.timeframeBar.el),
        h('div', { class: 'buying-power' }, h('span', {}, 'Buying power'), this.cashEl),
        h(
          'section',
          { class: 'section' },
          h('h2', { class: 'section__title' }, 'Top movers'),
          h('p', { class: 'section__subtitle' }, 'Stocks making the biggest moves today.'),
          this.moversGrid,
        ),
        h('p', { class: 'page-disclaimer' }, 'Market data from Yahoo Finance; real-time where available. StoinksView is a paper-trading demo, and nothing here is financial advice.'),
      ),
      h('aside', { class: 'page__side' }, h('div', { class: 'side-stack' }, this.lists.el)),
    );
    root.append(this.el);

    this.chart = new StockChart(this.chartHost, { formatPrice: (value) => formatPrice(value), formatAxisPrice });
    this.chart.on('hover', (hover) => this.#onHover(hover));

    this.#offs.push(
      this.store.watch('timeframe', (timeframe) => {
        this.timeframeBar.setActive(timeframe);
        this.#loadPortfolio();
      }),
      this.portfolio.on('change', () => this.#loadPortfolio()),
    );
    this.#loadPortfolio();
    this.#loadMovers();
    this.#timer = window.setInterval(() => {
      if (document.hidden) return;
      this.#loadPortfolio({ background: true });
      this.#loadMovers();
      this.lists.refresh();
    }, REFRESH_INTERVAL_MS);
  }

  /** Stop the refresh timer, cancel requests and unsubscribe. */
  unmount() {
    window.clearInterval(this.#timer);
    this.#abort?.abort();
    this.#unwatch();
    for (const off of this.#offs) off();
    this.chart.destroy();
    this.lists.destroy();
  }

  /**
   * Load the portfolio value series for the current timeframe (seeding starter positions first if
   * needed). The chart only appears once every holding's prices have loaded.
   * @param {object} [options]
   * @param {boolean} [options.background=false] Periodic refresh: no loading state, and a failure keeps the current chart.
   */
  async #loadPortfolio({ background = false } = {}) {
    const token = ++this.#token;
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    const tf = getTimeframe(this.store.get('timeframe'));
    this.cashEl.textContent = formatPrice(this.portfolio.cash);
    if (!background) this.chartStatus.set(this.#valueSeries ? 'refreshing' : 'loading');

    try {
      this.marketData.assertAvailable();
      await this.portfolio.ensureSeeded(this.marketData);
      const series = await this.portfolio.getValueSeries(this.marketData, tf.id, { signal: abort.signal });
      if (token !== this.#token) return;
      this.cashEl.textContent = formatPrice(this.portfolio.cash);
      this.#watchHoldings(series.holdings ?? []);

      if (!series.points.length) {
        this.#valueSeries = null;
        this.header.setSummary({ value: series.value, change: 0, changePct: 0, label: tf.changeLabel });
        this.chartStatus.set('error', { message: 'Buy a stock to start your portfolio chart.', retryable: false });
        return;
      }
      this.#valueSeries = { ...series, timeframe: tf.id };
      this.chart.setFormatters({
        formatTime: (t) => formatChartTime(t, tf.id),
        formatAxisTime: (t) => formatAxisTime(t, tf.id),
      });
      this.chart.setData({
        points: series.points,
        reference: series.reference,
        showReference: tf.id === '1D',
        xEnd: tf.id === '1D' ? series.session?.end ?? null : null,
      });
      this.#renderHeader();
      this.chartStatus.set('ready');
    } catch (error) {
      if (token !== this.#token || error?.name === 'AbortError') return;
      if (background && this.#valueSeries) return; // keep the chart we have
      this.chartStatus.set('error', { message: error.message || "Couldn't load your portfolio.", retryable: error.code !== 'NO_SERVER' });
      if (!this.#valueSeries) this.header.setSummary({ value: NaN, change: NaN, changePct: NaN, label: '' });
    }
  }

  /** Portfolio value and change for the range; sets the page's up/down color. */
  #renderHeader() {
    const series = this.#valueSeries;
    const value = series.points.at(-1).c;
    const change = value - series.reference;
    this.header.setSummary({
      value,
      change,
      changePct: series.reference ? (change / series.reference) * 100 : 0,
      label: getTimeframe(series.timeframe).changeLabel,
    });
    this.el.dataset.trend = change >= 0 ? 'up' : 'down';
  }

  /**
   * Follow real-time ticks for every holding and move the portfolio's latest value with them.
   * @param {{ symbol: string, shares: number, lastPrice: number }[]} holdings
   */
  #watchHoldings(holdings) {
    this.#unwatch();
    this.#unwatch = this.marketData.watch(
      holdings.map((h) => h.symbol),
      () => this.#onTick(holdings),
    );
  }

  /**
   * Recompute the current value from the latest quotes and update the chart's last point.
   * @param {{ symbol: string, shares: number, lastPrice: number }[]} holdings
   */
  #onTick(holdings) {
    const series = this.#valueSeries;
    if (!series) return;
    let value = this.portfolio.cash;
    for (const holding of holdings) value += holding.shares * (this.marketData.peekQuote(holding.symbol)?.price ?? holding.lastPrice);
    const last = series.points.at(-1);
    const previous = last.c;
    last.o = last.h = last.l = last.c = value;
    this.chart.updatePoints(series.points);
    this.#renderHeader();
    this.header.flash(Math.sign(value - previous));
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
   * Chart scrub: preview the hovered value, or restore the header.
   * @param {{ index: number, point: import('../../services/marketData/seriesUtils.js').Bar } | null} hover
   */
  #onHover(hover) {
    const series = this.#valueSeries;
    if (!hover || !series) {
      this.header.clearPreview();
      return;
    }
    const change = hover.point.c - series.reference;
    this.header.preview({ value: hover.point.c, change, changePct: series.reference ? (change / series.reference) * 100 : 0 });
  }
}
