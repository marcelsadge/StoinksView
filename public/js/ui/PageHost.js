/**
 * Mounts one page at a time into the main content area and unmounts the previous one,
 * so pages can clean up subscriptions, timers and charts.
 */
export class PageHost {
  constructor(root, createPage) {
    this.root = root;
    this.createPage = createPage;
    this.current = null;
    this.key = null;
    this.route = null;
  }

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
