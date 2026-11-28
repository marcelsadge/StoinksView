import { h, setTrendClass } from '../dom.js';
import { formatChange, formatPrice } from '../../utils/format.js';

/**
 * Numbers shown in the header.
 * @typedef {object} PriceSummary
 * @property {number} value Price (NaN shows "—").
 * @property {number} change Change from the baseline.
 * @property {number} changePct Change in percent.
 * @property {string} label e.g. "Today" or "Past year".
 */

/**
 * Big name + price + "+$1.23 (+0.65%) Today" block at the top of a page.
 *   setLoading(true)  → skeleton until real data arrives
 *   preview()         → shows the hovered value while the user scrubs the chart
 *   flash(direction)  → brief green/red pulse when a live tick moves the price
 *   setExtended()     → smaller pre-market / after-hours price to the right of the price (hidden when null)
 *   setFutures()      → smaller 24/7 futures price after that (hidden when null)
 */
export class PriceHeader {
  /** True while the user scrubs the chart; summaries are stored but not painted. */
  #previewing = false;
  #flashTimer = 0;

  /**
   * @param {object} [options]
   * @param {string} [options.title=''] Company name above the price; hidden when empty.
   * @param {HTMLElement | null} [options.titleAccessory=null] Shown at the right end of the title's row (e.g. a symbol toggle).
   */
  constructor({ title = '', titleAccessory = null } = {}) {
    this.titleEl = h('h1', { class: 'price-header__title', hidden: !title }, title);
    this.valueEl = h('div', { class: 'price-header__value' }, ' ');
    this.changeEl = h('span', { class: 'price-header__change' });
    this.labelEl = h('span', { class: 'price-header__label' });
    this.extendedEl = h('div', { class: 'price-header__extended', hidden: true });
    this.futuresEl = h('div', { class: 'price-header__extended price-header__futures', hidden: true });
    this.el = h(
      'section',
      { class: 'price-header' },
      titleAccessory ? h('div', { class: 'price-header__title-row' }, this.titleEl, titleAccessory) : this.titleEl,
      h('div', { class: 'price-header__value-row' }, this.valueEl, this.extendedEl, this.futuresEl),
      h('div', { class: 'price-header__change-row' }, this.changeEl, this.labelEl),
    );
    this.currency = 'USD';
    /** @type {PriceSummary | null} Last numbers from {@link PriceHeader#setSummary}. */
    this.summary = null;
  }

  /** @param {string} title Shown above the price; hidden when empty. */
  setTitle(title) {
    this.titleEl.textContent = title;
    this.titleEl.hidden = !title;
  }

  /** @param {string | null | undefined} currency ISO code for formatting (USD when empty). */
  setCurrency(currency) {
    this.currency = currency || 'USD';
  }

  /** @param {boolean} loading Show skeleton placeholders instead of numbers. */
  setLoading(loading) {
    this.el.classList.toggle('is-loading', loading);
  }

  /**
   * Default (non-hover) numbers. While the user is scrubbing, they're stored and shown afterwards.
   * Also ends the loading state.
   * @param {PriceSummary} summary
   */
  setSummary(summary) {
    this.summary = summary;
    this.setLoading(false);
    if (!this.#previewing) this.#paint(summary);
  }

  /**
   * Show the value under the chart cursor (no change label).
   * @param {{ value: number, change: number, changePct: number }} point
   */
  preview({ value, change, changePct }) {
    this.#previewing = true;
    this.#paint({ value, change, changePct, label: '' });
  }

  /** Stop previewing and show the latest summary again. */
  clearPreview() {
    this.#previewing = false;
    if (this.summary) this.#paint(this.summary);
  }

  /**
   * Briefly pulse the price green or red. Skipped while previewing.
   * @param {number} direction Positive for up, negative for down, 0 for no flash.
   */
  flash(direction) {
    if (this.#previewing || !direction) return;
    this.valueEl.classList.remove('flash-up', 'flash-down');
    void this.valueEl.offsetWidth; // restart the animation
    this.valueEl.classList.add(direction > 0 ? 'flash-up' : 'flash-down');
    window.clearTimeout(this.#flashTimer);
    this.#flashTimer = window.setTimeout(() => this.valueEl.classList.remove('flash-up', 'flash-down'), 700);
  }

  /**
   * Show or hide the pre-market / after-hours line.
   * @param {import('../../services/marketData/seriesUtils.js').ExtendedQuote | null | undefined} extended
   */
  setExtended(extended) {
    this.extendedEl.hidden = !extended;
    if (!extended) return;
    const change = h('span', { class: 'price-header__change' }, formatChange(extended.change, extended.changePct, this.currency));
    setTrendClass(change, extended.change);
    this.extendedEl.replaceChildren(
      h('span', { class: 'price-header__extended-price' }, formatPrice(extended.price, this.currency)),
      change,
      h('span', { class: 'price-header__label' }, extended.session === 'pre' ? 'Pre-market' : 'After hours'),
    );
  }

  /**
   * Show or hide the 24/7 stock futures price (e.g. over the weekend).
   * @param {import('../../services/marketData/StockFutures.js').FuturesQuote | null | undefined} futures
   */
  setFutures(futures) {
    this.futuresEl.hidden = !futures;
    if (!futures) return;
    const change = h('span', { class: 'price-header__change' }, formatChange(futures.change, futures.changePct, this.currency));
    setTrendClass(change, futures.change);
    const source = [futures.venue, futures.market].filter(Boolean).join(' · ');
    this.futuresEl.title =
      `Perpetual futures on Hyperliquid${source ? ` (${source})` : ''}, trading 24/7. ` +
      'Change is vs. the last regular-session price.';
    this.futuresEl.replaceChildren(
      h('span', { class: 'price-header__extended-price' }, formatPrice(futures.price, this.currency)),
      change,
      h('span', { class: 'price-header__label' }, 'Futures'),
    );
  }

  /** @param {PriceSummary} summary */
  #paint({ value, change, changePct, label }) {
    this.valueEl.textContent = formatPrice(value, this.currency);
    this.changeEl.textContent = Number.isFinite(change) ? formatChange(change, changePct, this.currency) : '';
    setTrendClass(this.changeEl, change ?? 0);
    this.labelEl.textContent = label ?? '';
  }
}
