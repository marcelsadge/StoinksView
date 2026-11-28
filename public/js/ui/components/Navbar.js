import { h } from '../dom.js';
import { LOGO_SVG, icon } from '../icons.js';
import { SearchBox } from './SearchBox.js';
import { AccountMenu } from './AccountMenu.js';

/** Top navigation: logo, ticker search, links, account menu and the assistant panel toggle. */
export class Navbar {
  /**
   * @param {object} deps
   * @param {HTMLElement} deps.root Navbar element; its children are replaced on mount.
   * @param {import('../../core/Store.js').Store} deps.store
   * @param {import('../../core/Router.js').Router} deps.router
   * @param {import('../../services/PortfolioService.js').PortfolioService} deps.portfolio
   * @param {import('../../services/marketData/MarketDataService.js').MarketDataService} deps.marketData
   * @param {import('../../services/serverInfo.js').ServerCapabilities} deps.serverCaps
   * @param {import('../../ai/sidebar/AISidebar.js').AISidebar} deps.sidebar Toggled by the Assistant button.
   */
  constructor({ root, store, router, portfolio, marketData, serverCaps, sidebar }) {
    this.root = root;
    this.store = store;
    this.router = router;
    this.sidebar = sidebar;
    this.search = new SearchBox({
      onSelect: (symbol) => router.toStock(symbol),
      onPreview: (symbol) => marketData.warm(symbol, store.get('timeframe')),
    });
    this.account = new AccountMenu({ store, portfolio, marketData, serverCaps });
  }

  /** Render, and keep the active link and Assistant button in sync with the route and panel. */
  mount() {
    const investing = h('a', { class: 'navbar__link', href: '#/' }, 'Investing');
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
      h('nav', { class: 'navbar__links', 'aria-label': 'Main' }, investing, this.account.el, assistant),
    );

    const syncRoute = (route) => investing.classList.toggle('is-active', route?.name === 'home');
    const syncAssistant = (open) => assistant.classList.toggle('is-active', open);
    this.store.watch('route', syncRoute);
    this.sidebar.on('toggle', syncAssistant);
    syncRoute(this.store.get('route'));
    syncAssistant(this.sidebar.isOpen);
  }
}
