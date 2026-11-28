import { useEffect, useRef, useState } from 'react';
import { MOVING_AVERAGE_PERIODS, MOVING_AVERAGE_TIMEFRAME, REFRESH_INTERVAL_MS } from '../config.js';
import { formatPercent, formatPrice } from '../utils/format.js';
import { useServices } from '../app/context.js';
import { useVisibleInterval } from '../app/hooks.js';
import { trendClass } from './Icon.jsx';

/** @typedef {import('../services/marketData/seriesUtils.js').Series} Series */

/**
 * Side card on a stock page: simple moving averages of the last 50, 100, 200 and 350 daily closes,
 * and how far the latest price sits above or below each. Loads two years of daily bars (refreshed
 * every {@link REFRESH_INTERVAL_MS}); live ticks update the newest daily bar in the market data
 * cache, so a new `price` also re-reads the cached series.
 * @param {{ symbol: string, price?: number }} props `price`: latest price from a quote or tick.
 */
export function MovingAveragesPanel({ symbol, price }) {
  const { marketData } = useServices();
  const [data, setData] = useState(/** @type {{ closes: number[], currency: string } | null} */ (null));
  const [error, setError] = useState('');
  const hasData = useRef(false);

  /** @param {Series} series Daily bars. */
  const applySeries = (series) => {
    hasData.current = true;
    setData({ closes: series.points.map((p) => p.c).filter(Number.isFinite), currency: series.currency ?? 'USD' });
  };

  const [loadCount, setLoadCount] = useState(0);
  useVisibleInterval(() => setLoadCount((n) => n + 1), REFRESH_INTERVAL_MS);
  // Load (or refresh) the daily history. Failures keep any averages already on screen.
  useEffect(() => {
    const abort = new AbortController();
    const cached = marketData.peekSeries(symbol, MOVING_AVERAGE_TIMEFRAME.id);
    if (cached) applySeries(cached);
    marketData
      .getSeries(symbol, MOVING_AVERAGE_TIMEFRAME.id, { signal: abort.signal, priority: 'low' })
      .then(applySeries)
      .catch((err) => {
        if (err?.name === 'AbortError') return;
        if (!hasData.current) setError(err?.message || "Couldn't load price history.");
      });
    return () => abort.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketData, symbol, loadCount]);

  // A tick: pick up the tick-updated newest daily bar.
  useEffect(() => {
    if (!Number.isFinite(price)) return;
    const cached = marketData.peekSeries(symbol, MOVING_AVERAGE_TIMEFRAME.id);
    if (cached) applySeries(cached);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketData, symbol, price]);

  const closes = data?.closes ?? null;
  const currency = data?.currency ?? 'USD';
  const last = Number.isFinite(price) ? price : closes?.length ? closes.at(-1) : NaN;
  const loading = !data;

  /** @param {number} period @returns {number | null} Mean of the most recent closes, or null without enough history. */
  const average = (period) => {
    if (!closes || closes.length < period) return null;
    let sum = 0;
    for (let i = closes.length - period; i < closes.length; i++) sum += closes[i];
    return sum / period;
  };

  let body;
  let footer;
  if (error && !data) {
    body = <p className="ma-card__message">{error}</p>;
    footer = '';
  } else {
    body = MOVING_AVERAGE_PERIODS.map((period) => {
      const label = <span className="ma-row__label">{`${period}-day`}</span>;
      if (loading) {
        return (
          <div className="ma-row" key={period}>
            {label}
            <span className="ma-row__value skeleton-text">{' '}</span>
          </div>
        );
      }
      const value = average(period);
      if (value == null) {
        return (
          <div className="ma-row" key={period}>
            {label}
            <span className="ma-row__na" title={`Fewer than ${period} trading days of history`}>
              -
            </span>
          </div>
        );
      }
      const pct = Number.isFinite(last) && value ? ((last - value) / value) * 100 : NaN;
      return (
        <div className="ma-row" key={period}>
          {label}
          <span className="ma-row__right">
            <span className="ma-row__value">{formatPrice(value, currency)}</span>
            <span className={`ma-row__diff ${trendClass(pct)}`.trim()}>
              {Number.isFinite(pct) ? `${formatPercent(Math.abs(pct), { signed: false })} ${pct >= 0 ? 'above' : 'below'}` : '—'}
            </span>
          </span>
        </div>
      );
    });
    footer =
      loading || !Number.isFinite(last)
        ? 'Simple moving averages of the most recent trading days.'
        : `Compared with the last price of ${formatPrice(last, currency)}.`;
  }

  return (
    <section className="ma-card" aria-label="Moving averages">
      <div className="ma-card__header">
        <h2 className="ma-card__title">Moving averages</h2>
        <span className="ma-card__sub">Daily closes</span>
      </div>
      <div className="ma-card__body">{body}</div>
      <div className="ma-card__footer">{footer}</div>
    </section>
  );
}
