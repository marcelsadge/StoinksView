import { h, setTrendClass } from '../dom.js';
import { formatChange, formatPrice } from '../../utils/format.js';

/**
 * Big name + price + "+$1.23 (+0.65%) Today" block at the top of a page.
 *   setLoading(true)  → skeleton until real data arrives
 *   preview()         → shows the hovered value while the user scrubs the chart
 *   flash(direction)  → brief green/red pulse when a live tick moves the price
 *   setExtended()     → second line for pre-market / after-hours prices
 */
export class PriceHeader {
  #previewing = false;
  #flashTimer = 0;

  constructor({ title = '' } = {}) {
    this.titleEl = h('h1', { class: 'price-header__title', hidden: !title }, title);
    this.valueEl = h('div', { class: 'price-header__value' }, ' ');
    this.changeEl = h('span', { class: 'price-header__change' });
    this.labelEl = h('span', { class: 'price-header__label' });
    this.extendedEl = h('div', { class: 'price-header__extended', hidden: true });
    this.el = h(
      'section',
      { class: 'price-header' },
      this.titleEl,
      this.valueEl,
      h('div', { class: 'price-header__change-row' }, this.changeEl, this.labelEl),
      this.extendedEl,
    );
    this.currency = 'USD';
    this.summary = null;
  }

  setTitle(title) {
    this.titleEl.textContent = title;
    this.titleEl.hidden = !title;
  }

  setCurrency(currency) {
    this.currency = currency || 'USD';
  }

  setLoading(loading) {
    this.el.classList.toggle('is-loading', loading);
  }

  /** Default (non-hover) numbers. While the user is scrubbing, they're stored and shown afterwards. */
  setSummary(summary) {
    this.summary = summary;
    this.setLoading(false);
    if (!this.#previewing) this.#paint(summary);
  }

  preview({ value, change, changePct }) {
    this.#previewing = true;
    this.#paint({ value, change, changePct, label: '' });
  }

  clearPreview() {
    this.#previewing = false;
    if (this.summary) this.#paint(this.summary);
  }

  flash(direction) {
    if (this.#previewing || !direction) return;
    this.valueEl.classList.remove('flash-up', 'flash-down');
    void this.valueEl.offsetWidth; // restart the animation
    this.valueEl.classList.add(direction > 0 ? 'flash-up' : 'flash-down');
    window.clearTimeout(this.#flashTimer);
    this.#flashTimer = window.setTimeout(() => this.valueEl.classList.remove('flash-up', 'flash-down'), 700);
  }

  /** extended: { price, change, changePct, session: 'pre' | 'post' } or null */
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

  #paint({ value, change, changePct, label }) {
    this.valueEl.textContent = formatPrice(value, this.currency);
    this.changeEl.textContent = Number.isFinite(change) ? formatChange(change, changePct, this.currency) : '';
    setTrendClass(this.changeEl, change ?? 0);
    this.labelEl.textContent = label ?? '';
  }
}
