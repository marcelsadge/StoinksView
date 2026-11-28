import { h, setTrendClass } from '../dom.js';
import { icon } from '../icons.js';
import { StockChart } from '../../chart/StockChart.js';
import { formatChange, formatPrice } from '../../utils/format.js';
import { ChartControls } from './ChartControls.js';
import { OverlayLegend } from './OverlayLegend.js';
import { RsiPane } from './RsiPane.js';
import { TimeframeBar } from './TimeframeBar.js';

/** @typedef {import('../../config.js').ChartType} ChartType */
/** @typedef {import('../../config.js').ChartOptions} ChartOptions */
/** @typedef {import('../../chart/overlays.js').OverlaySpec} OverlaySpec */
/** @typedef {import('../../services/marketData/seriesUtils.js').Bar} Bar */

/**
 * Price summary shown in the fullscreen header.
 * @typedef {object} FullscreenSummary
 * @property {number} value Last price.
 * @property {number} change Change over the range.
 * @property {number} changePct
 * @property {string} label e.g. "Past year".
 * @property {number} reference Baseline the change is measured from (hover previews use it too).
 * @property {'up' | 'down'} trend
 * @property {string} [currency]
 */

/** Zoom step of the + and − buttons (share of bars kept / added). */
const ZOOM_STEP = 0.7;

/**
 * A full-window, trading-terminal style view of one stock's chart in Robinhood's look: price and
 * time axes, mouse-wheel zoom, drag to pan, drag either axis to stretch it (see StockChart's
 * `navigable` mode), plus range buttons, chart type, the overlay legend and Auto / Reset controls.
 *
 * It takes the place of the main column (navbar and page) and the assistant inside the app shell,
 * so the Indicators panel on the left stays put and usable; an Indicators button in its header
 * opens and closes that panel.
 *
 * It owns no data: the stock page feeds `chart` the same bars, overlays and settings as its own
 * chart, and calls the setters below. It asks the browser for real fullscreen (of the app shell,
 * so the panel comes along) when it can, and closes on Esc, on the close button, or when the
 * browser leaves fullscreen.
 */
export class FullscreenChart {
  /** Set while we hold browser fullscreen, so leaving it closes the view. */
  #nativeFullscreen = false;
  /** @type {FullscreenSummary | null} */
  #summary = null;
  /** @type {HTMLElement | null} Element the view is mounted in (the app shell). */
  #container = null;
  /** Page scroll position, restored on close (the page is hidden meanwhile). */
  #pageScroll = 0;
  /** @type {Array<() => void>} */
  #offs = [];

  /**
   * @param {object} options
   * @param {string} options.symbol
   * @param {string} options.name Company or fund name.
   * @param {string} options.timeframe Active range id.
   * @param {ChartType} options.type
   * @param {ChartOptions} options.options
   * @param {(value: number) => string} options.formatPrice Price labels (chart and legend).
   * @param {(timeframe: string) => void} options.onTimeframeChange
   * @param {(timeframe: string) => void} [options.onTimeframePreview] Hovering a range button (to prefetch).
   * @param {(type: ChartType) => void} options.onTypeChange
   * @param {(patch: Partial<ChartOptions>) => void} options.onOptionsChange
   * @param {(id: string) => void} options.onRemoveOverlay
   * @param {() => void} options.onClearOverlays
   * @param {() => void} options.onClose Called once when the view closes (the owner then destroys it).
   * @param {import('./IndicatorsSidebar.js').IndicatorsSidebar} [options.indicatorsPanel] Toggled by the header's Indicators button.
   * @param {import('../../core/Store.js').Store} [options.store] Its `indicators` decide whether the RSI panel shows.
   */
  constructor({
    symbol,
    name,
    timeframe,
    type,
    options,
    formatPrice: priceFormat,
    onTimeframeChange,
    onTimeframePreview,
    onTypeChange,
    onOptionsChange,
    onRemoveOverlay,
    onClearOverlays,
    onClose,
    indicatorsPanel,
    store,
  }) {
    this.onClose = onClose;
    this.indicatorsPanel = indicatorsPanel;
    this.store = store;
    this.indicatorsButton = indicatorsPanel
      ? h(
          'button',
          { class: 'fs-chart__indicators', type: 'button', title: 'Toggle the indicators panel', onclick: () => indicatorsPanel.toggle() },
          h('span', { html: icon('chart', 15) }),
          'Indicators',
        )
      : null;
    this.priceFormat = priceFormat;

    this.valueEl = h('span', { class: 'fs-chart__price' }, '—');
    this.changeEl = h('span', { class: 'fs-chart__change' });
    this.labelEl = h('span', { class: 'fs-chart__range' });
    this.ohlcEl = h('span', { class: 'fs-chart__ohlc', hidden: true });
    this.controls = new ChartControls({ type, options, onTypeChange, onOptionsChange, toggles: ['showVolume'] });
    this.legend = new OverlayLegend({ formatPrice: priceFormat, onRemove: onRemoveOverlay, onClear: onClearOverlays });

    this.autoButton = h(
      'button',
      { class: 'fs-chart__tool fs-chart__auto', type: 'button', title: 'Autoscale price (double-click the price axis)', 'aria-pressed': 'true', onclick: () => this.chart.setAutoScale(Boolean(this.chart.view.y)) },
      'Auto',
    );
    const tools = h(
      'div',
      { class: 'fs-chart__tools', role: 'group', 'aria-label': 'Zoom' },
      this.#toolButton('minus', 'Zoom out', () => this.chart.zoomBy(1 / ZOOM_STEP)),
      this.#toolButton('plus', 'Zoom in', () => this.chart.zoomBy(ZOOM_STEP)),
      this.#toolButton('reset', 'Reset view (double-click the chart)', () => this.chart.resetView()),
      this.autoButton,
    );
    this.timeframeBar = new TimeframeBar({ active: timeframe, onChange: onTimeframeChange, onPreview: onTimeframePreview, trailing: tools });

    this.host = h('div', { class: 'fs-chart__host' });
    this.el = h(
      'div',
      { class: 'fs-chart', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${symbol} chart`, dataset: { trend: 'up' }, tabindex: '-1' },
      h(
        'header',
        { class: 'fs-chart__bar' },
        h(
          'div',
          { class: 'fs-chart__quote' },
          h('span', { class: 'fs-chart__symbol' }, symbol),
          name && name !== symbol ? h('span', { class: 'fs-chart__name' }, name) : null,
          this.valueEl,
          this.changeEl,
          this.labelEl,
          this.ohlcEl,
        ),
        h(
          'div',
          { class: 'fs-chart__actions' },
          this.indicatorsButton,
          this.controls.el,
          h('button', { class: 'fs-chart__close', type: 'button', title: 'Exit full screen (Esc)', 'aria-label': 'Exit full screen', html: icon('collapse', 18), onclick: () => this.close() }),
        ),
      ),
      this.legend.el,
      h('div', { class: 'fs-chart__body' }, this.host),
      this.timeframeBar.el,
    );
    this.#syncTools({ x: null, y: null });
  }

  /**
   * Show the view in place of the page, next to the Indicators panel (in browser fullscreen when
   * allowed), and create its chart.
   */
  open() {
    const container = document.querySelector('.app') ?? document.body;
    this.#container = container;
    this.#pageScroll = document.getElementById('page-root')?.scrollTop ?? 0;
    container.append(this.el);
    document.documentElement.classList.add('has-fs-chart');
    if (this.indicatorsPanel) {
      const sync = (open) => {
        this.indicatorsButton.classList.toggle('is-active', open);
        this.indicatorsButton.setAttribute('aria-pressed', String(open));
      };
      sync(this.indicatorsPanel.isOpen);
      this.#offs.push(this.indicatorsPanel.on('toggle', sync));
    }
    this.chart = new StockChart(this.host, { navigable: true, formatPrice: this.priceFormat });
    this.chart.setMessage('Loading…');
    this.chart.on('hover', (hover) => this.#onHover(hover));
    this.chart.on('view', (view) => this.#syncTools(view));
    if (this.store) {
      this.rsiPane = new RsiPane({ chart: this.chart, store: this.store });
      this.timeframeBar.el.before(this.rsiPane.el);
    }
    document.addEventListener('keydown', this.#onKeyDown);
    document.addEventListener('fullscreenchange', this.#onFullscreenChange);
    this.el.focus({ preventScroll: true });
    container
      .requestFullscreen?.({ navigationUI: 'hide' })
      .then(() => {
        this.#nativeFullscreen = true;
      })
      .catch(() => {}); // not allowed (e.g. in an iframe): the fixed overlay still fills the window
  }

  /** Leave fullscreen, remove the view and tell the owner. Safe to call more than once. */
  close() {
    if (!this.chart) return;
    document.removeEventListener('keydown', this.#onKeyDown);
    document.removeEventListener('fullscreenchange', this.#onFullscreenChange);
    if (this.#nativeFullscreen && document.fullscreenElement === this.#container) document.exitFullscreen().catch(() => {});
    this.#nativeFullscreen = false;
    for (const off of this.#offs.splice(0)) off();
    this.rsiPane?.destroy();
    this.rsiPane?.el.remove();
    this.rsiPane = null;
    this.chart.destroy();
    this.chart = null;
    this.el.remove();
    document.documentElement.classList.remove('has-fs-chart');
    const pageRoot = document.getElementById('page-root');
    if (pageRoot) pageRoot.scrollTop = this.#pageScroll;
    this.onClose();
  }

  /** @param {string} timeframe Highlight a range button. */
  setTimeframe(timeframe) {
    this.timeframeBar.setActive(timeframe);
  }

  /** @param {{ type?: ChartType, options?: ChartOptions }} state Reflect chart type and toggles. */
  setControls(state) {
    this.controls.update(state);
  }

  /** @param {OverlaySpec[]} specs Overlays in the legend (the chart gets them from the owner). */
  setOverlays(specs) {
    this.legend.setOverlays(specs);
    this.#refreshLegendValues();
  }

  /** @param {FullscreenSummary} summary Price, change and trend for the current range. */
  setSummary(summary) {
    this.#summary = summary;
    this.el.dataset.trend = summary.trend;
    if (!this.chart?.isHovering) this.#paint(summary.value, summary.change, summary.changePct, summary.label);
    this.#refreshLegendValues();
  }

  /** Re-read the legend's indicator values (after new bars or series arrive). */
  #refreshLegendValues() {
    if (this.chart && !this.chart.isHovering) this.legend.setValues(this.chart.overlayValuesAt());
  }

  /**
   * @param {string} name Icon name.
   * @param {string} label Tooltip and accessible name.
   * @param {() => void} onclick
   * @returns {HTMLButtonElement}
   */
  #toolButton(name, label, onclick) {
    return h('button', { class: 'fs-chart__tool', type: 'button', title: label, 'aria-label': label, html: icon(name, 15), onclick });
  }

  /**
   * @param {number} value
   * @param {number} change
   * @param {number} changePct
   * @param {string} label
   */
  #paint(value, change, changePct, label) {
    const currency = this.#summary?.currency;
    this.valueEl.textContent = formatPrice(value, currency);
    this.changeEl.textContent = Number.isFinite(change) ? formatChange(change, changePct, currency) : '';
    setTrendClass(this.changeEl, change ?? 0);
    this.labelEl.textContent = label;
  }

  /**
   * Scrubbing: show the hovered bar's close (with change from the baseline), its OHLC, and the
   * indicator values at that bar; restore the live values when the pointer leaves.
   * @param {{ index: number, point: Bar } | null} hover
   */
  #onHover(hover) {
    const summary = this.#summary;
    if (!hover || !summary) {
      this.ohlcEl.hidden = true;
      if (summary) this.#paint(summary.value, summary.change, summary.changePct, summary.label);
      this.#refreshLegendValues();
      return;
    }
    const { point } = hover;
    const change = point.c - summary.reference;
    this.#paint(point.c, change, summary.reference ? (change / summary.reference) * 100 : 0, this.chart.formatTime(point.t));
    const fmt = (v) => (Number.isFinite(v) ? this.priceFormat(v) : '—');
    this.ohlcEl.hidden = false;
    this.ohlcEl.replaceChildren(
      ...[
        ['O', point.o],
        ['H', point.h],
        ['L', point.l],
        ['C', point.c],
      ].map(([key, value]) => h('span', {}, h('b', {}, key), fmt(value))),
    );
    this.legend.setValues(this.chart.overlayValuesAt(hover.index));
  }

  /** @param {import('../../chart/StockChart.js').ChartView} view Light up "Auto" while autoscaling. */
  #syncTools(view) {
    const auto = !view.y;
    this.autoButton.classList.toggle('is-active', auto);
    this.autoButton.setAttribute('aria-pressed', String(auto));
  }

  /**
   * Esc closes (when the browser didn't already use it to leave fullscreen), unless it's for
   * something focused in the Indicators panel.
   * @param {KeyboardEvent} event
   */
  #onKeyDown = (event) => {
    if (event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault();
      this.close();
    }
  };

  /** The browser left fullscreen (Esc, F11, …): close the view too. */
  #onFullscreenChange = () => {
    if (this.#nativeFullscreen && !document.fullscreenElement) {
      this.#nativeFullscreen = false;
      this.close();
    }
  };
}
