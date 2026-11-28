import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, trendClass } from '../Icon.jsx';
import { formatChange, formatPrice } from '../../utils/format.js';
import { useLayout } from '../../app/context.js';
import { useLatest } from '../../app/hooks.js';
import { ChartControls, TimeframeBar } from './ChartBits.jsx';
import { OverlayLegend } from './OverlayLegend.jsx';
import { RsiPane } from './RsiPane.jsx';
import { StockChartView } from './StockChartView.jsx';

/** @typedef {import('../../config.js').ChartType} ChartType */
/** @typedef {import('../../config.js').ChartOptions} ChartOptions */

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
 * It owns no data: its chart follows the page's {@link ChartFeed}. It asks the browser for real
 * fullscreen (of the app shell, so the panel comes along) when it can, and closes on Esc, on the
 * close button, or when the browser leaves fullscreen.
 *
 * @param {object} props
 * @param {string} props.symbol
 * @param {string} props.name Company or fund name.
 * @param {import('../../chart/ChartFeed.js').ChartFeed} props.feed
 * @param {import('../../chart/overlays.js').OverlaySpec[]} props.specs Overlays (for the legend).
 * @param {FullscreenSummary | null} props.summary
 * @param {string} props.timeframe Active range id.
 * @param {ChartType} props.type
 * @param {ChartOptions} props.options
 * @param {(value: number) => string} props.formatPrice Price labels (chart and legend).
 * @param {(timeframe: string) => void} props.onTimeframeChange
 * @param {(timeframe: string) => void} [props.onTimeframePreview] Hovering a range button (to prefetch).
 * @param {(type: ChartType) => void} props.onTypeChange
 * @param {(patch: Partial<ChartOptions>) => void} props.onOptionsChange
 * @param {(id: string) => void} [props.onRemoveOverlay]
 * @param {() => void} [props.onClearOverlays]
 * @param {() => void} props.onClose The view wants to close (the owner then unmounts it).
 */
export function FullscreenChart({
  symbol,
  name,
  feed,
  specs,
  summary,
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
}) {
  const { shell, pageRoot, indicatorsOpen, toggleIndicators } = useLayout();
  const rootRef = useRef(null);
  const [chart, setChart] = useState(null);
  const [hover, setHover] = useState(null);
  const [auto, setAuto] = useState(true);
  const close = useLatest(onClose);

  // Take over the shell (and browser fullscreen when allowed); undo it all on unmount.
  useEffect(() => {
    const pageScroll = pageRoot?.scrollTop ?? 0;
    let nativeFullscreen = false;
    let mounted = true;
    document.documentElement.classList.add('has-fs-chart');
    rootRef.current?.focus({ preventScroll: true });

    // Esc closes (when the browser didn't already use it to leave fullscreen), unless it's for
    // something focused in the Indicators panel.
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        close.current();
      }
    };
    // The browser left fullscreen (Esc, F11, …): close the view too.
    const onFullscreenChange = () => {
      if (nativeFullscreen && !document.fullscreenElement) {
        nativeFullscreen = false;
        close.current();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    shell
      ?.requestFullscreen?.({ navigationUI: 'hide' })
      .then(() => {
        if (mounted) nativeFullscreen = true;
        else if (document.fullscreenElement === shell) document.exitFullscreen().catch(() => {});
      })
      .catch(() => {}); // not allowed (e.g. in an iframe): the fixed overlay still fills the window

    return () => {
      mounted = false;
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      if (nativeFullscreen && document.fullscreenElement === shell) document.exitFullscreen().catch(() => {});
      document.documentElement.classList.remove('has-fs-chart');
      if (pageRoot) pageRoot.scrollTop = pageScroll;
    };
  }, [shell, pageRoot, close]);

  // Scrubbing shows the hovered bar's close (with change from the baseline) and its OHLC.
  const currency = summary?.currency;
  let price = summary?.value ?? NaN;
  let change = summary?.change ?? NaN;
  let changePct = summary?.changePct ?? NaN;
  let label = summary?.label ?? '';
  if (hover && summary && chart) {
    price = hover.point.c;
    change = hover.point.c - summary.reference;
    changePct = summary.reference ? (change / summary.reference) * 100 : 0;
    label = chart.formatTime(hover.point.t);
  }
  const fmt = (v) => (Number.isFinite(v) ? priceFormat(v) : '—');

  const tool = (iconName, title, onClick) => (
    <button className="fs-chart__tool" type="button" title={title} aria-label={title} onClick={onClick}>
      <Icon name={iconName} size={15} />
    </button>
  );
  const tools = (
    <div className="fs-chart__tools" role="group" aria-label="Zoom">
      {tool('minus', 'Zoom out', () => chart?.zoomBy(1 / ZOOM_STEP))}
      {tool('plus', 'Zoom in', () => chart?.zoomBy(ZOOM_STEP))}
      {tool('reset', 'Reset view (double-click the chart)', () => chart?.resetView())}
      <button
        className={`fs-chart__tool fs-chart__auto${auto ? ' is-active' : ''}`}
        type="button"
        title="Autoscale price (double-click the price axis)"
        aria-pressed={auto}
        onClick={() => chart?.setAutoScale(Boolean(chart.view.y))}
      >
        Auto
      </button>
    </div>
  );

  const view = (
    <div className="fs-chart" role="dialog" aria-modal="true" aria-label={`${symbol} chart`} data-trend={summary?.trend ?? 'up'} tabIndex={-1} ref={rootRef}>
      <header className="fs-chart__bar">
        <div className="fs-chart__quote">
          <span className="fs-chart__symbol">{symbol}</span>
          {name && name !== symbol ? <span className="fs-chart__name">{name}</span> : null}
          <span className="fs-chart__price">{summary ? formatPrice(price, currency) : '—'}</span>
          <span className={`fs-chart__change ${trendClass(change ?? 0)}`}>{Number.isFinite(change) ? formatChange(change, changePct, currency) : ''}</span>
          <span className="fs-chart__range">{label}</span>
          <span className="fs-chart__ohlc" hidden={!hover}>
            {hover
              ? [
                  ['O', hover.point.o],
                  ['H', hover.point.h],
                  ['L', hover.point.l],
                  ['C', hover.point.c],
                ].map(([key, value]) => (
                  <span key={key}>
                    <b>{key}</b>
                    {fmt(value)}
                  </span>
                ))
              : null}
          </span>
        </div>
        <div className="fs-chart__actions">
          <button
            className={`fs-chart__indicators${indicatorsOpen ? ' is-active' : ''}`}
            type="button"
            title="Toggle the indicators panel"
            aria-pressed={indicatorsOpen}
            onClick={toggleIndicators}
          >
            <span>
              <Icon name="chart" size={15} />
            </span>
            Indicators
          </button>
          <ChartControls type={type} options={options} onTypeChange={onTypeChange} onOptionsChange={onOptionsChange} toggles={['showVolume']} />
          <button className="fs-chart__close" type="button" title="Exit full screen (Esc)" aria-label="Exit full screen" onClick={() => onClose()}>
            <Icon name="collapse" size={18} />
          </button>
        </div>
      </header>
      <OverlayLegend specs={specs} chart={chart} formatPrice={priceFormat} onRemove={onRemoveOverlay} onClear={onClearOverlays} />
      <div className="fs-chart__body">
        <StockChartView
          feed={feed}
          className="fs-chart__host"
          navigable
          formatPrice={priceFormat}
          type={type}
          options={options}
          initialMessage="Loading…"
          onHover={setHover}
          onView={(v) => setAuto(!v.y)}
          onChart={setChart}
        />
      </div>
      <RsiPane chart={chart} />
      <TimeframeBar active={timeframe} onChange={onTimeframeChange} onPreview={onTimeframePreview} trailing={tools} />
    </div>
  );
  return shell ? createPortal(view, shell) : view;
}
