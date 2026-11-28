/**
 * What every page implements.
 * @typedef {object} Page
 * @property {(root: HTMLElement) => void} mount Render into `root` and start subscriptions.
 * @property {() => void} unmount Stop timers, subscriptions and requests.
 */

/** @typedef {import('../core/Router.js').Route} Route */

/**
 * Mounts one page at a time into the main content area and unmounts the previous one,
 * so pages can clean up subscriptions, timers and charts.
 */
export class PageHost {
  /**
   * @param {HTMLElement} root Main content area.
   * @param {(route: Route) => Page} createPage Builds the page for a route.
   */
  constructor(root, createPage) {
    this.root = root;
    this.createPage = createPage;
    /** @type {Page | null} */
    this.current = null;
    /** @type {string | null} Identifies the mounted page (`home` or `stock:SYMBOL`). */
    this.key = null;
    /** @type {Route | null} */
    this.route = null;
  }

  /**
   * Mount the page for a route, unless that page is already showing (e.g. only the hash's casing changed).
   * @param {Route} route
   */
  show(route) {
    const key = route.name === 'stock' ? `stock:${route.symbol}` : route.name;
    if (key === this.key) return;
    this.current?.unmount();
    this.root.replaceChildren();
    this.root.scrollTop = 0;
    this.key = key;
    this.route = route;
    this.current = this.createPage(route);
    this.current.mount(this.root);
  }

  /** Re-create the current page (e.g. after switching the market data source). */
  reload() {
    if (!this.route) return;
    this.key = null;
    this.show(this.route);
  }
}
