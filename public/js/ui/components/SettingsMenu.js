import { h } from '../dom.js';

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

/** "Settings" dropdown: the market data source. */
export class SettingsMenu {
  /**
   * @param {object} deps
   * @param {import('../../core/Store.js').Store} deps.store Holds `marketDataMode`, which the dropdown sets.
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {import('../../services/serverInfo.js').ServerCapabilities} deps.serverCaps
   */
  constructor({ store, marketData, serverCaps }) {
    this.store = store;
    this.marketData = marketData;
    this.serverCaps = serverCaps;

    this.button = h(
      'button',
      { class: 'navbar__link', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => this.toggle() },
      'Settings',
    );
    this.panel = h('div', { class: 'settings-menu', role: 'dialog', 'aria-label': 'Settings', hidden: true });
    this.el = h('div', { class: 'navbar__settings' }, this.button, this.panel);

    document.addEventListener('pointerdown', (event) => {
      if (!this.el.contains(event.target)) this.close();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.close();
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

  /** Show the panel with the current settings. */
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

  /** Build the panel: market data source and a note on its status. */
  #render() {
    const select = h(
      'select',
      {
        class: 'input input--sm',
        onchange: (event) => {
          this.store.set({ marketDataMode: event.target.value });
          this.#render();
        },
      },
      Object.entries(MODE_LABELS).map(([mode, label]) => h('option', { value: mode }, label)),
    );
    select.value = this.store.get('marketDataMode');
    let note;
    if (this.store.get('marketDataMode') === 'simulated') note = 'Showing simulated prices. Switch to Live for real market data.';
    else if (!this.serverCaps.market) note = 'Real prices need the Node server: run "npm start" in the StoinksView folder, then reload.';
    else note = STREAM_NOTES[this.marketData.streamStatus] ?? STREAM_NOTES.idle;

    this.panel.replaceChildren(
      h('label', { class: 'settings-menu__field' }, h('span', {}, 'Market data'), select),
      h('p', { class: 'settings-menu__note' }, note),
    );
  }
}
