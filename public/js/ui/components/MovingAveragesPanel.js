import { h, setTrendClass } from '../dom.js';
import { MOVING_AVERAGE_PERIODS, MOVING_AVERAGE_TIMEFRAME } from '../../config.js';
import { formatPercent, formatPrice } from '../../utils/format.js';

/** @typedef {import('../../services/marketData/seriesUtils.js').Series} Series */

/**
 * Side card on a stock page: simple moving averages of the last 50, 100, 200 and 350 daily closes,
 * and how far the latest price sits above or below each. Loads two years of daily bars; live ticks
 * update the newest bar, so {@link MovingAveragesPanel#setPrice} recomputes from the cached series.
 */
export class MovingAveragesPanel {
  /** @type {number[] | null} Daily closes, oldest first; null until loaded. */
  #closes = null;
  #price = NaN;
  #currency = 'USD';
  /** @type {'loading' | 'ready' | 'error'} */
  #state = 'loading';
  #errorMessage = '';
  #loadToken = 0;
  /** @type {AbortController | null} */
  #abort = null;

  /**
   * @param {object} deps
   * @param {string} deps.symbol Ticker symbol.
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   */
  constructor({ symbol, marketData }) {
    this.symbol = symbol;
    this.marketData = marketData;
    this.body = h('div', { class: 'ma-card__body' });
    this.footer = h('div', { class: 'ma-card__footer' });
    this.el = h(
      'section',
      { class: 'ma-card', 'aria-label': 'Moving averages' },
      h('div', { class: 'ma-card__header' }, h('h2', { class: 'ma-card__title' }, 'Moving averages'), h('span', { class: 'ma-card__sub' }, 'Daily closes')),
      this.body,
      this.footer,
    );
    this.#render();
  }

  /**
   * Load (or refresh) the daily history. Failures keep any averages already on screen.
   * @returns {Promise<void>}
   */
  async load() {
    const token = ++this.#loadToken;
    this.#abort?.abort();
    const abort = new AbortController();
    this.#abort = abort;
    const cached = this.marketData.peekSeries(this.symbol, MOVING_AVERAGE_TIMEFRAME.id);
    if (cached) this.#useSeries(cached);
    try {
      const series = await this.marketData.getSeries(this.symbol, MOVING_AVERAGE_TIMEFRAME.id, { signal: abort.signal, priority: 'low' });
      if (token === this.#loadToken) this.#useSeries(series);
    } catch (error) {
      if (token !== this.#loadToken || error?.name === 'AbortError' || this.#closes) return;
      this.#state = 'error';
      this.#errorMessage = error?.message || "Couldn't load price history.";
      this.#render();
    }
  }

  /**
   * Latest price (from a quote or tick). Also picks up the tick-updated newest daily bar.
   * @param {number} price
   */
  setPrice(price) {
    if (!Number.isFinite(price)) return;
    this.#price = price;
    const cached = this.marketData.peekSeries(this.symbol, MOVING_AVERAGE_TIMEFRAME.id);
    if (cached) this.#useSeries(cached);
    else this.#render();
  }

  /** Cancel the pending request. */
  destroy() {
    this.#abort?.abort();
  }

  /** @param {Series} series Daily bars. */
  #useSeries(series) {
    this.#closes = series.points.map((p) => p.c).filter(Number.isFinite);
    this.#currency = series.currency ?? 'USD';
    if (!Number.isFinite(this.#price) && this.#closes.length) this.#price = this.#closes.at(-1);
    this.#state = 'ready';
    this.#render();
  }

  /**
   * @param {number} period Number of most recent closes.
   * @returns {number | null} Their mean, or null without enough history.
   */
  #average(period) {
    const closes = this.#closes;
    if (!closes || closes.length < period) return null;
    let sum = 0;
    for (let i = closes.length - period; i < closes.length; i++) sum += closes[i];
    return sum / period;
  }

  #render() {
    if (this.#state === 'error') {
      this.body.replaceChildren(h('p', { class: 'ma-card__message' }, this.#errorMessage));
      this.footer.textContent = '';
      return;
    }
    const loading = this.#state === 'loading';
    this.body.replaceChildren(
      ...MOVING_AVERAGE_PERIODS.map((period) => {
        const label = h('span', { class: 'ma-row__label' }, `${period}-day`);
        if (loading) return h('div', { class: 'ma-row' }, label, h('span', { class: 'ma-row__value skeleton-text' }, ' '));
        const value = this.#average(period);
        if (value == null) {
          return h('div', { class: 'ma-row' }, label, h('span', { class: 'ma-row__na', title: `Fewer than ${period} trading days of history` }, '-'));
        }
        const pct = Number.isFinite(this.#price) && value ? ((this.#price - value) / value) * 100 : NaN;
        const diff = h('span', { class: 'ma-row__diff' }, Number.isFinite(pct) ? `${formatPercent(Math.abs(pct), { signed: false })} ${pct >= 0 ? 'above' : 'below'}` : '—');
        setTrendClass(diff, pct);
        return h(
          'div',
          { class: 'ma-row' },
          label,
          h('span', { class: 'ma-row__right' }, h('span', { class: 'ma-row__value' }, formatPrice(value, this.#currency)), diff),
        );
      }),
    );
    this.footer.textContent =
      loading || !Number.isFinite(this.#price)
        ? 'Simple moving averages of the most recent trading days.'
        : `Compared with the last price of ${formatPrice(this.#price, this.#currency)}.`;
  }
}
