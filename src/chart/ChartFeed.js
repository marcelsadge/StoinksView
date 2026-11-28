/** @typedef {import('./StockChart.js').StockChart} StockChart */
/** @typedef {import('./overlays.js').OverlaySpec} OverlaySpec */
/** @typedef {import('../services/marketData/seriesUtils.js').Bar} Bar */

/**
 * The data one or more charts show: bars, baseline, formatters, overlays, daily history and
 * economic series. A page writes to its feed; every attached chart gets each update, and a chart
 * attached later (the fullscreen view) is first caught up with everything so far.
 *
 * Display settings (chart type, volume, axes) are not part of the feed: each chart view sets its own.
 */
export class ChartFeed {
  /** @type {Set<StockChart>} */
  #charts = new Set();
  /** @type {Parameters<StockChart['setFormatters']>[0] | null} */
  #formatters = null;
  /** @type {Parameters<StockChart['setData']>[0] | null} */
  #data = null;
  /** @type {OverlaySpec[]} */
  #overlays = [];
  /** @type {Bar[]} */
  #daily = [];
  /** @type {Map<string, Array<{ t: number, v: number }>>} */
  #macro = new Map();

  /**
   * Start sending updates to a chart, after giving it the current state.
   * @param {StockChart} chart
   * @returns {() => void} Detach.
   */
  attach(chart) {
    chart.setDailyHistory(this.#daily);
    for (const [source, points] of this.#macro) chart.setMacroSeries(source, points);
    chart.setOverlays(this.#overlays);
    if (this.#formatters) chart.setFormatters(this.#formatters);
    if (this.#data) chart.setData(this.#data);
    this.#charts.add(chart);
    return () => this.#charts.delete(chart);
  }

  /** @param {Parameters<StockChart['setFormatters']>[0]} formatters */
  setFormatters(formatters) {
    this.#formatters = { ...this.#formatters, ...formatters };
    for (const chart of this.#charts) chart.setFormatters(formatters);
  }

  /**
   * New bars and baseline (resets hover and, for new bars, pan/zoom).
   * @param {Parameters<StockChart['setData']>[0]} data
   */
  setData(data) {
    this.#data = data;
    for (const chart of this.#charts) chart.setData(data);
  }

  /**
   * Same view, updated bars (e.g. a live tick); keeps hover and zoom.
   * @param {Bar[]} points
   */
  updatePoints(points) {
    if (this.#data) this.#data = { ...this.#data, points };
    for (const chart of this.#charts) chart.updatePoints(points);
  }

  /** @param {OverlaySpec[]} specs */
  setOverlays(specs) {
    this.#overlays = specs;
    for (const chart of this.#charts) chart.setOverlays(specs);
  }

  /** @param {Bar[]} points Daily bars for the moving-average indicators. */
  setDailyHistory(points) {
    this.#daily = points;
    for (const chart of this.#charts) chart.setDailyHistory(points);
  }

  /**
   * @param {string} source e.g. `global-m2`.
   * @param {Array<{ t: number, v: number }>} points
   */
  setMacroSeries(source, points) {
    this.#macro.set(source, points);
    for (const chart of this.#charts) chart.setMacroSeries(source, points);
  }
}
