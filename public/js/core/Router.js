import { EventEmitter } from './EventEmitter.js';

/**
 * Hash-based router (#/ and #/stocks/AAPL) so the app works on any static file server.
 * The current route is kept in the store under `route`; navigation updates it synchronously,
 * so code that navigates and then immediately reads the route sees the new value.
 */
export class Router extends EventEmitter {
  #onLocationChange = () => this.#apply(parseHash(window.location.hash));

  constructor(store) {
    super();
    this.store = store;
  }

  start() {
    window.addEventListener('hashchange', this.#onLocationChange);
    window.addEventListener('popstate', this.#onLocationChange);
    this.#onLocationChange();
  }

  navigate(path) {
    const hash = `#${path}`;
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
    this.#apply(parseHash(hash));
  }

  toHome() {
    this.navigate('/');
  }

  toStock(symbol) {
    this.navigate(`/stocks/${encodeURIComponent(String(symbol).toUpperCase())}`);
  }

  #apply(route) {
    if (sameRoute(route, this.store.get('route'))) return;
    this.store.set({ route });
    this.emit('route', route);
  }
}

export function parseHash(hash) {
  const path = String(hash ?? '').replace(/^#/, '') || '/';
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

function sameRoute(a, b) {
  return a?.name === b?.name && a?.symbol === b?.symbol;
}
