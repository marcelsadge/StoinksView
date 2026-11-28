import { h, setTrendClass } from '../dom.js';
import { createSparkline } from './Sparkline.js';
import { getTicker } from '../../data/tickers.js';
import { formatPercent, formatPrice, formatShares } from '../../utils/format.js';

/** @typedef {import('../../services/marketData/seriesUtils.js').Quote} Quote */

/**
 * One list row's live parts.
 * @typedef {object} Row
 * @property {string} symbol
 * @property {import('./Sparkline.js').Sparkline} spark
 * @property {HTMLElement} price
 * @property {HTMLElement} change
 * @property {number | null} last Last price shown, to decide the flash direction.
 */

/**
 * Right-hand "Stocks" (positions) and "Watchlist" card on the home page. All rows load through one
 * batched quote request, then follow real-time ticks. Rows show a skeleton until real data arrives.
 */
export class ListsPanel {
  /** @type {Row[]} */
  #rows = [];
  /** @type {Array<() => void>} */
  #offs = [];
  #unwatch = () => {};

  /**
   * Builds the card immediately and rebuilds it whenever positions or the watchlist change.
   * @param {object} deps
   * @param {import('../../services/PortfolioService.js').PortfolioService} deps.portfolio
   * @param {import('../../services/WatchlistService.js').WatchlistService} deps.watchlist
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {(symbol: string) => void} [deps.onPreview] A row was hovered (preload its chart).
   */
  constructor({ portfolio, watchlist, marketData, onPreview }) {
    this.portfolio = portfolio;
    this.watchlist = watchlist;
    this.marketData = marketData;
    this.onPreview = onPreview;
    this.el = h('div', { class: 'lists-card' });
    this.#offs.push(
      portfolio.on('change', () => this.#build()),
      watchlist.on('change', () => this.#build()),
    );
    this.#build();
  }

  /** Re-request every row's quote (served from cache when fresh). */
  refresh() {
    for (const row of this.#rows) this.#load(row);
  }

  /** Stop live updates and service subscriptions. */
  destroy() {
    this.#unwatch();
    for (const off of this.#offs) off();
  }

  /** Render both lists, subscribe to their symbols' ticks, and load quotes. */
  #build() {
    this.#rows = [];
    const positions = this.portfolio.positions();
    const watched = this.watchlist.list();
    const children = [h('div', { class: 'lists-card__header' }, 'Stocks')];
    if (positions.length) {
      for (const p of positions) children.push(this.#row(p.symbol, `${formatShares(p.shares)} share${p.shares === 1 ? '' : 's'}`));
    } else {
      children.push(h('p', { class: 'lists-card__empty' }, 'No positions yet. Buy a stock and it shows up here.'));
    }
    children.push(h('div', { class: 'lists-card__header lists-card__header--sub' }, 'Watchlist'));
    if (watched.length) {
      for (const symbol of watched) children.push(this.#row(symbol, getTicker(symbol).name));
    } else {
      children.push(h('p', { class: 'lists-card__empty' }, 'Add stocks from their pages to follow them here.'));
    }
    this.el.replaceChildren(...children);

    this.#unwatch();
    this.#unwatch = this.marketData.watch(
      this.#rows.map((row) => row.symbol),
      ({ symbol, quote }) => {
        for (const row of this.#rows) if (row.symbol === symbol) this.#fill(row, quote, true);
      },
    );
    this.refresh();
  }

  /**
   * Create a row (linking to the stock page) and register it in `#rows`.
   * @param {string} symbol
   * @param {string} subtitle Share count or company name.
   * @returns {HTMLAnchorElement}
   */
  #row(symbol, subtitle) {
    const spark = createSparkline();
    const price = h('span', { class: 'list-row__price skeleton-text' }, ' ');
    const change = h('span', { class: 'list-row__change' });
    const el = h(
      'a',
      { class: 'list-row', href: `#/stocks/${encodeURIComponent(symbol)}`, onpointerenter: () => this.onPreview?.(symbol) },
      h('div', { class: 'list-row__info' }, h('span', { class: 'list-row__symbol' }, symbol), h('span', { class: 'list-row__subtitle' }, subtitle)),
      spark.el,
      h('div', { class: 'list-row__quote' }, price, change),
    );
    this.#rows.push({ symbol, spark, price, change, last: null });
    return el;
  }

  /**
   * Fetch a row's quote; on failure show "—".
   * @param {Row} row
   */
  async #load(row) {
    try {
      this.#fill(row, await this.marketData.getQuote(row.symbol), false);
    } catch {
      row.price.classList.remove('skeleton-text');
      row.price.textContent = '—';
      row.change.textContent = '';
    }
  }

  /**
   * Show a quote in a row.
   * @param {Row} row
   * @param {Quote | null} quote Ignored without a finite price.
   * @param {boolean} live From a real-time tick: flash the price if it moved.
   */
  #fill(row, quote, live) {
    if (!Number.isFinite(quote?.price)) return;
    row.spark.update(quote.spark, quote.previousClose);
    row.price.classList.remove('skeleton-text');
    row.price.textContent = formatPrice(quote.price, quote.currency);
    row.change.textContent = formatPercent(quote.changePct);
    setTrendClass(row.change, quote.change ?? 0);
    if (live && row.last !== null && quote.price !== row.last) {
      row.price.classList.remove('flash-up', 'flash-down');
      void row.price.offsetWidth;
      row.price.classList.add(quote.price > row.last ? 'flash-up' : 'flash-down');
    }
    row.last = quote.price;
  }
}
