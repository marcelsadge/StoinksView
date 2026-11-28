import { h } from '../dom.js';
import { LOGO_SVG, icon } from '../icons.js';
import { SearchBox } from './SearchBox.js';
import { SettingsMenu } from './SettingsMenu.js';

/** Top navigation: logo, ticker search, links, settings menu and the Indicators and Assistant panel toggles. */
export class Navbar {
  /**
   * @param {object} deps
   * @param {HTMLElement} deps.root Navbar element; its children are replaced on mount.
   * @param {import('../../core/Store.js').Store} deps.store
   * @param {import('../../core/Router.js').Router} deps.router
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {import('../../services/serverInfo.js').ServerCapabilities} deps.serverCaps
   * @param {import('../../ai/sidebar/AISidebar.js').AISidebar} deps.sidebar Toggled by the Assistant button.
   * @param {import('./IndicatorsSidebar.js').IndicatorsSidebar} deps.indicatorsPanel Toggled by the Indicators button.
   */
  constructor({ root, store, router, marketData, serverCaps, sidebar, indicatorsPanel }) {
    this.root = root;
    this.store = store;
    this.router = router;
    this.sidebar = sidebar;
    this.indicatorsPanel = indicatorsPanel;
    this.search = new SearchBox({
      onSelect: (symbol) => router.toStock(symbol),
      onPreview: (symbol) => marketData.warm(symbol, store.get('timeframe')),
      lookupName: async (symbol) => {
        try {
          return (await marketData.getQuote(symbol, { maxAge: Infinity }))?.name ?? '';
        } catch (error) {
          if (error.status === 404) return null;
          throw error;
        }
      },
    });
    this.settings = new SettingsMenu({ store, marketData, serverCaps });
  }

  /** Render, and keep the active link and panel buttons in sync with the route and panels. */
  mount() {
    const analyze = h('a', { class: 'navbar__link', href: '#/' }, 'Analyze');
    const options = h('a', { class: 'navbar__link', href: '#/options' }, 'Options');
    const indicators = h(
      'button',
      { class: 'navbar__ai', type: 'button', title: 'Toggle the indicators panel', onclick: () => this.indicatorsPanel.toggle() },
      h('span', { class: 'navbar__ai-icon', html: icon('chart', 16) }),
      h('span', { class: 'navbar__ai-label' }, 'Indicators'),
    );
    const assistant = h(
      'button',
      { class: 'navbar__ai', type: 'button', title: 'Toggle the chart assistant', onclick: () => this.sidebar.toggle() },
      h('span', { class: 'navbar__ai-icon', html: icon('sparkle', 16) }),
      h('span', { class: 'navbar__ai-label' }, 'Assistant'),
    );

    this.root.replaceChildren(
      h(
        'a',
        { class: 'navbar__brand', href: '#/', 'aria-label': 'StoinksView home' },
        h('span', { class: 'navbar__logo', html: LOGO_SVG }),
        h('span', { class: 'navbar__wordmark' }, 'StoinksView'),
      ),
      h('div', { class: 'navbar__search' }, this.search.el),
      h('nav', { class: 'navbar__links', 'aria-label': 'Main' }, analyze, options, this.settings.el, indicators, assistant),
    );

    const syncRoute = (route) => {
      analyze.classList.toggle('is-active', route?.name === 'home');
      options.classList.toggle('is-active', route?.name === 'options');
    };
    const syncIndicators = (open) => indicators.classList.toggle('is-active', open);
    const syncAssistant = (open) => assistant.classList.toggle('is-active', open);
    this.store.watch('route', syncRoute);
    this.indicatorsPanel.on('toggle', syncIndicators);
    this.sidebar.on('toggle', syncAssistant);
    syncRoute(this.store.get('route'));
    syncIndicators(this.indicatorsPanel.isOpen);
    syncAssistant(this.sidebar.isOpen);
  }
}
