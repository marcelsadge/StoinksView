import { useEffect, useLayoutEffect, useRef } from 'react';
import { StockChart } from '../../chart/StockChart.js';
import { useLatest } from '../../app/hooks.js';

/**
 * React host for the canvas {@link StockChart} engine. The chart follows a {@link ChartFeed} for its
 * data; type and display options are props (omit them to keep the engine's defaults).
 *
 * @param {object} props
 * @param {import('../../chart/ChartFeed.js').ChartFeed} props.feed
 * @param {string} [props.className=chart-host] Class of the element the canvas goes in.
 * @param {boolean} [props.navigable=false] Zoom, pan and axes (fullscreen view).
 * @param {(value: number) => string} props.formatPrice Price labels; may change between renders.
 * @param {(value: number, step: number) => string} [props.formatAxisPrice] Initial price-axis labels.
 * @param {import('../../config.js').ChartType} [props.type]
 * @param {Partial<import('../../config.js').ChartOptions>} [props.options] Only `showVolume` and `showGrid` are used.
 * @param {string} [props.initialMessage] Shown until the feed has data.
 * @param {(hover: { index: number, point: import('../../services/marketData/seriesUtils.js').Bar } | null) => void} [props.onHover]
 * @param {(view: import('../../chart/StockChart.js').ChartView) => void} [props.onView]
 * @param {(chart: StockChart | null) => void} [props.onChart] The engine instance once created (null when destroyed).
 */
export function StockChartView({ feed, className = 'chart-host', navigable = false, formatPrice, formatAxisPrice, type, options, initialMessage, onHover, onView, onChart }) {
  const hostRef = useRef(null);
  const chartRef = useRef(/** @type {StockChart | null} */ (null));
  const callbacks = useLatest({ formatPrice, onHover, onView, onChart });

  useLayoutEffect(() => {
    const chart = new StockChart(hostRef.current, {
      navigable,
      formatPrice: (value) => callbacks.current.formatPrice(value),
      formatAxisPrice,
    });
    chartRef.current = chart;
    if (initialMessage) chart.setMessage(initialMessage);
    const offHover = chart.on('hover', (hover) => callbacks.current.onHover?.(hover));
    const offView = chart.on('view', (view) => callbacks.current.onView?.(view));
    const detach = feed.attach(chart);
    callbacks.current.onChart?.(chart);
    return () => {
      detach();
      offHover();
      offView();
      chart.destroy();
      chartRef.current = null;
      callbacks.current.onChart?.(null);
    };
    // The engine is created once per feed; formatters and callbacks are read through refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, navigable]);

  useEffect(() => {
    if (type) chartRef.current?.setType(type);
  }, [type]);

  const showVolume = options?.showVolume;
  const showGrid = options?.showGrid;
  useEffect(() => {
    if (options) chartRef.current?.setOptions({ showVolume, showGrid });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showVolume, showGrid, Boolean(options)]);

  return <div className={className} ref={hostRef} />;
}
