import { EventEmitter } from './EventEmitter.js';

/**
 * Hash-based router (#/, #/stocks/AAPL and #/options) so the app works on any static file server.
 * The current route is kept in the store under `route`; navigation updates it synchronously,
 * so code that navigates and then immediately reads the route sees the new value.
 *
 * Events: `route` `(route)` whenever the route changes.
 */
export class Router extends EventEmitter {
  #onLocationChange = () => this.#apply(parseHash(window.location.hash));

  /**
   * @param {import('./Store.js').Store} store App store; the router writes `route` into it.
   */
  constructor(store) {
    super();
    this.store = store;
  }

  /** Listen for back/forward and manual hash edits, and apply the current URL once. */
  start() {
    window.addEventListener('hashchange', this.#onLocationChange);
    window.addEventListener('popstate', this.#onLocationChange);
    this.#onLocationChange();
  }

  /**
   * Go to a path, adding a history entry if the URL changes.
   * @param {string} path App path without the `#`, e.g. `/` or `/stocks/AAPL`.
   */
  navigate(path) {
    const hash = `#${path}`;
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    this.#apply(parseHash(hash));
  }

  /** Go to the home page. */
  toHome() {
    this.navigate('/');
  }

  /** Go to the options calculator. */
  toOptions() {
    this.navigate('/options');
  }

  /**
   * Go to a stock's detail page.
   * @param {string} symbol Ticker symbol (any case).
   */
  toStock(symbol) {
    this.navigate(`/stocks/${encodeURIComponent(String(symbol).toUpperCase())}`);
  }

  /**
   * Store and announce a route unless it's the one already showing.
   * @param {Route} route
   */
  #apply(route) {
    if (sameRoute(route, this.store.get('route'))) return;
    this.store.set({ route });
    this.emit('route', route);
  }
}

/**
 * A parsed location.
 * @typedef {object} Route
 * @property {'home' | 'stock' | 'options'} name Which page to show.
 * @property {string} [symbol] Upper-case ticker, present when `name` is `'stock'`.
 */

/**
 * Turn a location hash into a route. Anything unrecognized falls back to home.
 * @param {string | null | undefined} hash e.g. `#/stocks/aapl`.
 * @returns {Route}
 */
export function parseHash(hash) {
  const path = String(hash ?? '').replace(/^#/, '') || '/';
  if (/^\/options\/?$/i.test(path)) return { name: 'options' };
  const match = path.match(/^\/stocks\/([^/?#]+)/i);
  if (match) {
    let symbol = '';
    try {
      symbol = decodeURIComponent(match[1]).trim().toUpperCase();
    } catch {
      symbol = '';
    }
    if (symbol) return { name: 'stock', symbol };
  }
  return { name: 'home' };
}

/**
 * @param {Route | undefined} a
 * @param {Route | undefined} b
 * @returns {boolean} True if both point at the same page and symbol.
 */
function sameRoute(a, b) {
  return a?.name === b?.name && a?.symbol === b?.symbol;
}
