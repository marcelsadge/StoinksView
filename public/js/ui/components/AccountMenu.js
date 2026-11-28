import { h } from '../dom.js';
import { formatPrice } from '../../utils/format.js';

/** Market data dropdown options. */
const MODE_LABELS = {
  live: 'Live — Yahoo Finance (real-time)',
  simulated: 'Offline demo (simulated prices)',
};

/** Explanation shown for each real-time feed status. */
const STREAM_NOTES = {
  streaming: 'Real-time price stream connected.',
  polling: 'Streaming is unavailable, so prices refresh every 5 seconds.',
  connecting: 'Connecting to the real-time price stream…',
  idle: 'The real-time stream starts when prices are on screen.',
};

/** "Account" dropdown: paper-portfolio summary, market data source and a reset button. */
export class AccountMenu {
  /**
   * @param {object} deps
   * @param {import('../../core/Store.js').Store} deps.store Holds `marketDataMode`, which the dropdown sets.
   * @param {import('../../services/PortfolioService.js').PortfolioService} deps.portfolio
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {import('../../services/serverInfo.js').ServerCapabilities} deps.serverCaps
   */
  constructor({ store, portfolio, marketData, serverCaps }) {
    this.store = store;
    this.portfolio = portfolio;
    this.marketData = marketData;
    this.serverCaps = serverCaps;

    this.button = h(
      'button',
      { class: 'navbar__link', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.toggle() },
      'Account',
    );
    this.panel = h('div', { class: 'account-menu', role: 'dialog', 'aria-label': 'Account', hidden: true });
    this.el = h('div', { class: 'navbar__account' }, this.button, this.panel);

    document.addEventListener('pointerdown', (event) => {
      if (!this.el.contains(event.target)) this.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.close();
    });
    portfolio.on('change', () => {
      if (!this.panel.hidden) this.#render();
    });
    marketData.on('stream-status', () => {
      if (!this.panel.hidden) this.#render();
    });
  }

  /** Open if closed, close if open. */
  toggle() {
    if (this.panel.hidden) this.open();
    else this.close();
  }

  /** Show the panel with fresh numbers. */
  open() {
    this.panel.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.#render();
  }

  /** Hide the panel. */
  close() {
    this.panel.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  /** Build the panel: portfolio value (filled in when quotes arrive), buying power, data source and reset. */
  #render() {
    const valueEl = h('span', { class: 'account-menu__value' }, '…');
    const select = h(
      'select',
      { class: 'input input--sm', onchange: (event) => this.store.set({ marketDataMode: event.target.value }) },
      Object.entries(MODE_LABELS).map(([mode, label]) => h('option', { value: mode }, label)),
    );
    select.value = this.store.get('marketDataMode');
    let note;
    if (this.store.get('marketDataMode') === 'simulated') note = 'Showing simulated prices. Switch to Live for real market data.';
    else if (!this.serverCaps.market) note = 'Real prices need the Node server: run "npm start" in the StoinksView folder, then reload.';
    else note = STREAM_NOTES[this.marketData.streamStatus] ?? STREAM_NOTES.idle;

    this.panel.replaceChildren(
      h('div', { class: 'account-menu__title' }, 'Paper trading account'),
      h('div', { class: 'account-menu__row' }, h('span', {}, 'Portfolio value'), valueEl),
      h('div', { class: 'account-menu__row' }, h('span', {}, 'Buying power'), h('span', { class: 'account-menu__value' }, formatPrice(this.portfolio.cash))),
      h('label', { class: 'account-menu__field' }, h('span', {}, 'Market data'), select),
      h('p', { class: 'account-menu__note' }, note),
      h(
        'button',
        {
          class: 'btn btn--outline btn--block btn--sm',
          type: 'button',
          onclick: () => {
            if (window.confirm('Reset your paper portfolio to the starting balance and starter positions?')) {
              this.portfolio.reset();
              this.portfolio.ensureSeeded(this.marketData);
            }
          },
        },
        'Reset paper portfolio',
      ),
    );

    this.#portfolioValue().then(
      (value) => (valueEl.textContent = formatPrice(value)),
      () => (valueEl.textContent = '—'),
    );
  }

  /**
   * @returns {Promise<number>} Cash plus every position at its latest price.
   * @throws {Error} If any position's quote can't be loaded.
   */
  async #portfolioValue() {
    // One batched request for every position.
    const quotes = await Promise.all(this.portfolio.positions().map(async (p) => p.shares * (await this.marketData.getQuote(p.symbol)).price));
    return quotes.reduce((sum, v) => sum + v, this.portfolio.cash);
  }
}
