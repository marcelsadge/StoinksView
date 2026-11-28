import { useEffect, useMemo, useRef, useState } from 'react';
import { MOVING_AVERAGE_TIMEFRAME, REFRESH_INTERVAL_MS, getTimeframe } from '../../config.js';
import { ChartFeed } from '../../chart/ChartFeed.js';
import { summarizeSeries } from '../../services/marketData/seriesUtils.js';
import { loadMacroSeriesFor } from '../../services/macroData.js';
import { formatAxisPrice, formatAxisTime, formatChartTime } from '../../utils/format.js';
import { useServices } from '../../app/context.js';
import { useLatest } from '../../app/hooks.js';

/** @typedef {import('../../services/marketData/seriesUtils.js').Series} Series */
/** @typedef {import('../../services/marketData/seriesUtils.js').SeriesSummary} SeriesSummary */
/** @typedef {import('../../services/marketData/seriesUtils.js').Quote} Quote */

/**
 * What a chart page shows about its series.
 * @typedef {object} ChartData
 * @property {ChartFeed} feed Feeds the page chart and, while open, the fullscreen chart.
 * @property {Series | null} series Bars on screen.
 * @property {SeriesSummary | null} summary
 * @property {import('./ChartBits.jsx').ChartStatus} status
 * @property {boolean} failed Loading failed before anything could be shown.
 * @property {boolean} refreshFailed The latest refresh failed (older data is still showing).
 * @property {string | null} notFound Message for an unknown symbol (with `detectNotFound`).
 * @property {{ direction: number, seq: number } | null} tick Latest live tick that moved the series.
 * @property {() => void} retry Load the bars again.
 */

/**
 * Loads one symbol's bars for the store's timeframe into a {@link ChartFeed}, keeps them current with
 * real-time ticks and a refresh every {@link REFRESH_INTERVAL_MS} (while the tab is visible), and
 * supplies the daily history and economic series the active overlays need.
 *
 * Cached bars render immediately; otherwise the chart shows the loading skeleton (first load) or dims
 * under a progress bar (switching timeframe). A failed background refresh keeps the chart.
 *
 * @param {object} options
 * @param {string} options.symbol
 * @param {import('../../chart/overlays.js').OverlaySpec[]} options.specs Overlays to draw.
 * @param {boolean} [options.showReference=true] Draw the previous-close line on 1D.
 * @param {boolean} [options.detectNotFound=false] Report unknown symbols through `notFound`.
 * @param {boolean} [options.prefetch=false] Prefetch the other timeframes after the first load.
 * @param {(quote: Quote) => void} [options.onLive] Every real-time update for the symbol.
 * @param {() => void} [options.onRefresh] Called on every periodic refresh.
 * @returns {ChartData}
 */
export function useChartData({ symbol, specs, showReference = true, detectNotFound = false, prefetch = false, onLive, onRefresh }) {
  const { store, marketData } = useServices();
  const feed = useMemo(() => new ChartFeed(), [symbol]);
  const options = useLatest({ showReference, onLive, onRefresh, specs });
  const [state, setState] = useState({ series: null, summary: null, status: { state: 'loading' }, failed: false, refreshFailed: false, notFound: null, tick: null });
  const actions = useRef({ retry: () => {}, rerender: () => {} });

  useEffect(() => {
    /** @type {Series | null} */
    let series = null;
    /** @type {SeriesSummary | null} */
    let summary = null;
    let token = 0;
    let tickSeq = 0;
    let prefetched = false;
    let alive = true;
    /** @type {AbortController | null} */
    let abort = null;
    const patch = (next) => {
      if (alive) setState((s) => ({ ...s, ...next }));
    };

    /** Hand the bars, baseline and timeframe formatters to the charts. */
    const render = () => {
      const tf = getTimeframe(series.timeframe);
      const { currency } = series;
      feed.setFormatters({
        formatTime: (t) => formatChartTime(t, tf.id),
        formatAxisTime: (t) => formatAxisTime(t, tf.id),
        formatAxisPrice: (value, step) => formatAxisPrice(value, step, currency),
      });
      feed.setData({
        points: series.points,
        reference: summary.reference,
        showReference: tf.id === '1D' && options.current.showReference,
        xEnd: tf.id === '1D' ? series.session?.end ?? null : null,
      });
    };

    /**
     * Display loaded bars. Same timeframe and baseline → update points in place (keeps the hover);
     * otherwise re-render the chart.
     * @param {Series} next
     */
    const show = (next) => {
      const previous = series;
      const sameView =
        previous?.timeframe === next.timeframe && previous.previousClose === next.previousClose && previous.session?.end === next.session?.end;
      series = next;
      summary = summarizeSeries(next);
      if (!summary) {
        patch({ series, summary, refreshFailed: false, notFound: null, status: { state: 'error', message: `No ${getTimeframe(next.timeframe).label} prices for ${symbol} right now.` } });
        return;
      }
      if (sameView) feed.updatePoints(next.points);
      else render();
      patch({ series, summary, failed: false, refreshFailed: false, notFound: null, status: { state: 'ready' } });
    };

    /** @param {{ background?: boolean }} [opts] Background refresh: no loading state, and a failure keeps the chart. */
    const loadSeries = async ({ background = false } = {}) => {
      const mine = ++token;
      abort?.abort(); // a newer request supersedes the previous one
      const controller = new AbortController();
      abort = controller;
      const timeframe = store.get('timeframe');

      const cached = marketData.peekSeries(symbol, timeframe);
      if (cached) show(cached); // prefetched: render immediately, then refresh if it's old
      else if (!background) patch({ status: { state: series ? 'refreshing' : 'loading' } });

      try {
        const next = await marketData.getSeries(symbol, timeframe, { signal: controller.signal });
        if (mine !== token || !alive) return;
        show(next);
        if (prefetch && !prefetched) {
          prefetched = true;
          marketData.prefetch(symbol);
        }
      } catch (error) {
        if (mine !== token || !alive || error?.name === 'AbortError') return;
        if (series?.timeframe === timeframe) {
          patch({ refreshFailed: true }); // keep showing the data we have
          return;
        }
        if (detectNotFound && (error.status === 404 || error.code === 'NOT_FOUND')) {
          patch({ notFound: `We couldn't find a stock with the symbol "${symbol}".` });
        } else {
          patch({ status: { state: 'error', message: error.message || "Couldn't load prices.", retryable: error.code !== 'NO_SERVER' } });
        }
        if (!summary) patch({ failed: true });
      }
    };

    /** Daily history for the moving-average indicators. Failures are quiet: the lines just don't draw. */
    const loadDailyHistory = async () => {
      try {
        const daily = await marketData.getSeries(symbol, MOVING_AVERAGE_TIMEFRAME.id, { priority: 'low' });
        feed.setDailyHistory(daily.points);
      } catch {
        // indicators stay hidden until a later refresh succeeds
      }
    };

    const offLive = marketData.watch([symbol], ({ quote, timeframes }) => {
      options.current.onLive?.(quote);
      if (!series || !timeframes.includes(series.timeframe)) return;
      series = marketData.peekSeries(symbol, series.timeframe) ?? series;
      const previous = summary?.last.c;
      summary = summarizeSeries(series);
      if (!summary) return;
      feed.updatePoints(series.points);
      patch({ series, summary, tick: { direction: Math.sign(summary.last.c - previous) || 0, seq: ++tickSeq } });
    });
    const offTimeframe = store.watch('timeframe', () => loadSeries());
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      loadSeries({ background: true });
      loadDailyHistory();
      loadMacroSeriesFor(options.current.specs, (source, points) => feed.setMacroSeries(source, points));
      options.current.onRefresh?.();
    }, REFRESH_INTERVAL_MS);

    actions.current = {
      retry: () => loadSeries(),
      rerender: () => {
        if (series && summary) render();
      },
    };
    loadSeries();
    loadDailyHistory();

    return () => {
      alive = false;
      window.clearInterval(timer);
      abort?.abort();
      offLive();
      offTimeframe();
    };
    // `options` is a ref; the effect restarts only for a new symbol (and so a new feed).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feed, symbol, store, marketData]);

  // Overlays, and the economic series they draw (e.g. Global M2).
  useEffect(() => {
    feed.setOverlays(specs);
    loadMacroSeriesFor(specs, (source, points) => feed.setMacroSeries(source, points));
  }, [feed, specs]);

  // The previous-close line is part of the chart data.
  useEffect(() => actions.current.rerender(), [showReference]);

  return { feed, ...state, retry: () => actions.current.retry() };
}
