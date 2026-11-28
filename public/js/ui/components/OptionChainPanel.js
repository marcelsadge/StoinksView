import { h } from '../dom.js';
import { formatPrice } from '../../utils/format.js';
import { fetchOptionChain, midPrice } from '../../services/marketData/OptionChains.js';

/** @typedef {import('../../services/marketData/OptionChains.js').OptionChain} OptionChain */
/** @typedef {import('../../services/marketData/OptionChains.js').OptionContract} OptionContract */

/**
 * What the user picked from the chain.
 * @typedef {object} OptionPick
 * @property {'call' | 'put'} type
 * @property {OptionContract} contract
 * @property {number} price The clicked bid, mid or ask.
 * @property {number} expiration Expiration date (epoch ms, 00:00 UTC).
 * @property {OptionChain} chain The chain it came from (for the underlying price).
 */

const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

/**
 * Expiration label: "Dec 4", or "Jan 15 '27" outside the current year.
 * @param {number} ms
 * @returns {string}
 */
export function formatExpiration(ms) {
  const label = shortDate.format(ms);
  const year = new Date(ms).getUTCFullYear();
  return year === new Date().getUTCFullYear() ? label : `${label} '${String(year).slice(2)}`;
}

/**
 * "Choose an option" drawer: expiration tabs across the top, then calls | strike | puts with bid,
 * mid and ask. Clicking any price picks that contract at that price. A "Last" row marks where the
 * underlying trades, and the table scrolls there on open.
 */
export class OptionChainPanel {
  #symbol = '';
  /** @type {number | null} */
  #expiration = null;
  #token = 0;
  /** @type {OptionChain | null} */
  #chain = null;
  /** @type {HTMLElement | null} */
  #spotRow = null;
  /** @type {Element | null} Focus to restore on close. */
  #returnFocus = null;

  /**
   * @param {{ onPick: (pick: OptionPick) => void }} options
   */
  constructor({ onPick }) {
    this.onPick = onPick;
    this.title = h('h2', { class: 'opt-chain__title', id: 'opt-chain-title' }, 'Choose an option');
    this.dates = h('div', { class: 'opt-chain__dates', role: 'tablist', 'aria-label': 'Expiration dates' });
    this.note = h('p', { class: 'opt-chain__note' });
    this.body = h('div', { class: 'opt-chain__body' });
    const close = h('button', { class: 'opt-chain__close', type: 'button', 'aria-label': 'Close', onclick: () => this.close() }, '×');
    this.jump = h('button', { class: 'opt-chain__jump', type: 'button', onclick: () => this.#scrollToSpot('smooth') }, 'Jump to current price');
    this.panel = h(
      'div',
      { class: 'opt-chain', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'opt-chain-title', tabindex: '-1' },
      h('div', { class: 'opt-chain__head' }, this.title, close),
      this.dates,
      this.note,
      this.body,
      h('div', { class: 'opt-chain__foot' }, this.jump),
    );
    this.el = h('div', { class: 'opt-chain-layer', hidden: true, onpointerdown: (e) => e.target === this.el && this.close() }, this.panel);
    this.el.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.close();
    });
  }

  /** @returns {boolean} */
  get isOpen() {
    return !this.el.hidden;
  }

  /**
   * Open for a symbol and load an expiration.
   * @param {string} symbol
   * @param {number | null} [expiration] Start on this expiration (e.g. the currently selected option's).
   */
  open(symbol, expiration = null) {
    this.#returnFocus = document.activeElement;
    this.#symbol = symbol;
    this.title.textContent = `Choose an option · ${symbol}`;
    this.el.hidden = false;
    this.panel.focus();
    if (this.#chain?.symbol !== symbol) this.dates.replaceChildren();
    this.#load(expiration);
  }

  close() {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.#token += 1;
    if (this.#returnFocus instanceof HTMLElement) this.#returnFocus.focus();
  }

  /**
   * @param {number | null} expiration
   */
  async #load(expiration) {
    const token = ++this.#token;
    this.#expiration = expiration;
    this.#syncDates();
    this.body.replaceChildren(h('div', { class: 'opt-chain__status' }, 'Loading option chain…'));
    this.jump.hidden = true;
    try {
      const chain = await fetchOptionChain(this.#symbol, expiration);
      if (token !== this.#token) return;
      this.#chain = chain;
      this.#expiration = chain.expiration;
      this.#renderDates(chain);
      this.#renderTable(chain);
    } catch (error) {
      if (token !== this.#token) return;
      this.body.replaceChildren(h('div', { class: 'opt-chain__status is-error' }, error.message || 'Could not load options'));
    }
  }

  /** @param {OptionChain} chain */
  #renderDates(chain) {
    this.dates.replaceChildren(
      ...chain.expirations.map((ms) =>
        h(
          'button',
          {
            class: 'opt-chain__date',
            type: 'button',
            role: 'tab',
            dataset: { ms: String(ms) },
            onclick: () => ms !== this.#expiration && this.#load(ms),
          },
          formatExpiration(ms),
        ),
      ),
    );
    this.note.textContent = `${chain.name} · Prices from Yahoo Finance, may be delayed ~15 minutes`;
    this.#syncDates();
  }

  #syncDates() {
    for (const button of this.dates.children) {
      const active = Number(/** @type {HTMLElement} */ (button).dataset.ms) === this.#expiration;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
      if (active) button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }

  /** @param {OptionChain} chain */
  #renderTable(chain) {
    const callsByStrike = new Map(chain.calls.map((c) => [c.strike, c]));
    const putsByStrike = new Map(chain.puts.map((c) => [c.strike, c]));
    const strikes = [...new Set([...callsByStrike.keys(), ...putsByStrike.keys()])].sort((a, b) => a - b);
    const spot = chain.price;
    const currency = chain.currency;

    /**
     * Bid / mid / ask cells for one side of a strike.
     * @param {OptionContract | undefined} contract
     * @param {'call' | 'put'} type
     */
    const sideCells = (contract, type) => {
      if (!contract) return [h('td', { class: 'opt-chain__cell is-empty' }, '–'), h('td', { class: 'opt-chain__cell is-empty' }, '–'), h('td', { class: 'opt-chain__cell is-empty' }, '–')];
      const values = [contract.bid, midPrice(contract), contract.ask];
      return values.map((value, i) => {
        const kind = ['bid', 'mid', 'ask'][i];
        if (!(value > 0)) return h('td', { class: 'opt-chain__cell is-empty' }, '–');
        return h(
          'td',
          { class: `opt-chain__cell is-${kind}` },
          h(
            'button',
            {
              type: 'button',
              class: 'opt-chain__price',
              title: `${type === 'call' ? 'Call' : 'Put'} $${contract.strike} at ${kind} ${formatPrice(value, currency)}`,
              onclick: () => {
                this.onPick({ type, contract, price: value, expiration: chain.expiration, chain });
                this.close();
              },
            },
            value.toFixed(2),
          ),
        );
      });
    };

    const rows = [];
    this.#spotRow = null;
    let spotInserted = !(spot > 0);
    for (const strike of strikes) {
      if (!spotInserted && strike > spot) {
        this.#spotRow = h('tr', { class: 'opt-chain__spot' }, h('td', { colspan: '7' }, `Last: ${formatPrice(spot, currency)}`));
        rows.push(this.#spotRow);
        spotInserted = true;
      }
      const call = callsByStrike.get(strike);
      const put = putsByStrike.get(strike);
      rows.push(
        h(
          'tr',
          { class: `${spot > 0 && strike < spot ? 'call-itm' : ''}${spot > 0 && strike > spot ? ' put-itm' : ''}` },
          sideCells(call, 'call'),
          h('td', { class: 'opt-chain__strike' }, strike.toFixed(2)),
          sideCells(put, 'put'),
        ),
      );
    }

    const table = h(
      'table',
      { class: 'opt-chain__table' },
      h(
        'thead',
        null,
        h('tr', null, h('th', { colspan: '3', class: 'opt-chain__group' }, 'Calls'), h('th', { class: 'opt-chain__group' }), h('th', { colspan: '3', class: 'opt-chain__group' }, 'Puts')),
        h('tr', null, ['Bid', 'Mid', 'Ask', 'Strike', 'Bid', 'Mid', 'Ask'].map((label) => h('th', { scope: 'col' }, label))),
      ),
      h('tbody', null, rows),
    );
    this.body.replaceChildren(strikes.length ? table : h('div', { class: 'opt-chain__status' }, 'No contracts listed for this date.'));
    this.jump.hidden = !this.#spotRow;
    requestAnimationFrame(() => this.#scrollToSpot('auto'));
  }

  /** @param {ScrollBehavior} behavior */
  #scrollToSpot(behavior) {
    if (!this.#spotRow) return;
    const top = this.#spotRow.offsetTop - this.body.clientHeight / 2;
    this.body.scrollTo({ top: Math.max(0, top), behavior });
  }
}
