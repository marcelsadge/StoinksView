import { useEffect, useMemo, useRef, useState } from 'react';
import { HOME_SYMBOL, HOME_SYMBOLS, REFRESH_INTERVAL_MS, getTimeframe } from '../config.js';
import { TICKERS, TICKER_SYMBOLS, getTicker } from '../data/tickers.js';
import { indicatorOverlaySpecs } from '../chart/overlays.js';
import { formatAxisPrice, formatPercent, formatPrice } from '../utils/format.js';
import { useServices } from '../app/context.js';
import { useStoreValue, useVisibleInterval } from '../app/hooks.js';
import { Icon, trendClass } from '../components/Icon.jsx';
import { PriceHeader } from '../components/PriceHeader.jsx';
import { ListsPanel } from '../components/ListsPanel.jsx';
import { ChartFrame, TimeframeBar } from '../components/chart/ChartBits.jsx';
import { FullscreenChart } from '../components/chart/FullscreenChart.jsx';
import { OverlayLegend } from '../components/chart/OverlayLegend.jsx';
import { RsiPane } from '../components/chart/RsiPane.jsx';
import { StockChartView } from '../components/chart/StockChartView.jsx';
import { useChartData } from '../components/chart/useChartData.js';

/** Number of cards in "Top movers". */
const MOVER_COUNT = 6;
const DISCLAIMER =
  'Market data from Yahoo Finance and TradingView; real-time where available. StoinksView is for analysis only, and nothing here is financial advice.';

/**
 * Home (#/): a market overview chart (with the active indicators), top movers, and the
 * Watchlist card. A toggle at the right end of the title row switches the chart between the
 * {@link HOME_SYMBOLS} (SPY and Bitcoin); the choice is the store's `homeSymbol`. The chart only
 * renders once real bars have loaded, then follows real-time ticks.
 */
export function HomePage() {
  const { store, marketData } = useServices();
  const saved = useStoreValue('homeSymbol');
  const symbol = HOME_SYMBOLS.includes(saved) ? saved : HOME_SYMBOL;
  const [trend, setTrend] = useState('up');
  const warm = (s) => marketData.warm(s, store.get('timeframe'));

  return (
    <div className="page page--home" data-trend={trend}>
      <div className="page__main">
        <HomeChart key={symbol} symbol={symbol} onTrend={setTrend} />
        <section className="section">
          <h2 className="section__title">Top movers</h2>
          <p className="section__subtitle">Stocks making the biggest moves today.</p>
          <TopMovers onPreview={warm} />
        </section>
        <p className="page-disclaimer">{DISCLAIMER}</p>
      </div>
      <aside className="page__side">
        <div className="side-stack">
          <ListsPanel onPreview={warm} />
        </div>
      </aside>
    </div>
  );
}

/**
 * The header, chart, range buttons and RSI pane for one of the home symbols, plus its fullscreen
 * view. Re-created when the symbol changes. The home chart keeps its default look; the fullscreen
 * view uses (and changes) the store's chart type and options.
 * @param {{ symbol: string, onTrend: (trend: 'up' | 'down') => void }} props
 */
function HomeChart({ symbol, onTrend }) {
  const { store, marketData, controller } = useServices();
  const timeframe = useStoreValue('timeframe');
  const chartType = useStoreValue('chartType');
  const chartOptions = useStoreValue('chartOptions');
  const indicators = useStoreValue('indicators');
  const indicatorSettings = useStoreValue('indicatorSettings');
  const specs = useMemo(() => indicatorOverlaySpecs(indicators, indicatorSettings), [indicators, indicatorSettings]);

  const [extended, setExtended] = useState(null);
  const [futures, setFutures] = useState(null);
  /** Pre-market / after-hours and 24/7 futures prices next to the header price; nothing when unavailable. */
  const loadExtended = async (alive = () => true) => {
    const [ext, fut] = await Promise.all([marketData.getExtended(symbol), marketData.getFutures(symbol)]);
    if (!alive()) return;
    setExtended(ext);
    setFutures(fut);
  };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    loadExtended(() => mounted.current);
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol]);

  const { feed, series, summary, status, failed, tick, retry } = useChartData({
    symbol,
    specs,
    onLive: (quote) => setExtended(quote.extended),
    onRefresh: () => loadExtended(() => mounted.current),
  });
  useEffect(() => {
    if (summary) onTrend(summary.trend);
  }, [summary, onTrend]);

  const [chart, setChart] = useState(null);
  const [hover, setHover] = useState(null);
  const [fullscreen, setFullscreen] = useState(false);
  const expandRef = useRef(null);

  const info = getTicker(symbol);
  const currency = series?.currency;
  const priceFormat = (value) => formatPrice(value, currency);
  const other = HOME_SYMBOLS[(HOME_SYMBOLS.indexOf(symbol) + 1) % HOME_SYMBOLS.length];
  const toggleLabel = `Showing ${symbol}. Switch to ${other}`;
  const label = series ? getTimeframe(series.timeframe).changeLabel : '';
  const headerSummary = summary
    ? { value: summary.last.c, change: summary.change, changePct: summary.changePct, label }
    : failed
      ? { value: NaN, change: NaN, changePct: NaN, label: '' }
      : null;
  const preview =
    hover && summary
      ? {
          value: hover.point.c,
          change: hover.point.c - summary.reference,
          changePct: summary.reference ? ((hover.point.c - summary.reference) / summary.reference) * 100 : 0,
        }
      : null;
  const setTimeframe = (next) => store.set({ timeframe: next });
  const warmTimeframe = (next) => marketData.warm(symbol, next);

  // One switch at the right end of the title row: clicking anywhere on it flips to the other
  // symbol; the highlighted half shows which one is on the chart.
  const symbolToggle = (
    <button
      className="symbol-toggle"
      type="button"
      title={toggleLabel}
      aria-label={toggleLabel}
      onClick={() => store.set({ homeSymbol: other })}
      onPointerEnter={() => marketData.warm(other, store.get('timeframe'))}
    >
      {HOME_SYMBOLS.map((s) => (
        <span key={s} className={`symbol-toggle__option${s === symbol ? ' is-active' : ''}`}>
          {s}
        </span>
      ))}
    </button>
  );

  return (
    <>
      <PriceHeader
        title={`${info.unknown ? symbol : info.name} (${symbol})`}
        titleAccessory={symbolToggle}
        loading={!headerSummary}
        summary={headerSummary}
        preview={preview}
        currency={currency}
        tick={tick}
        extended={extended}
        futures={futures}
      />
      <div className="chart-section">
        <OverlayLegend specs={specs} chart={chart} formatPrice={priceFormat} />
        <ChartFrame status={status} onRetry={retry}>
          <StockChartView feed={feed} formatPrice={priceFormat} formatAxisPrice={formatAxisPrice} onHover={setHover} onChart={setChart} />
          <button className="chart-expand" type="button" title="Full screen chart" aria-label="Open full screen chart" ref={expandRef} onClick={() => setFullscreen(true)}>
            <Icon name="expand" size={16} />
          </button>
        </ChartFrame>
        <TimeframeBar active={timeframe} onChange={setTimeframe} onPreview={warmTimeframe} />
        <RsiPane chart={chart} />
      </div>

      {fullscreen ? (
        <FullscreenChart
          symbol={symbol}
          name={series?.name ?? (info.unknown ? symbol : info.name)}
          feed={feed}
          specs={specs}
          summary={
            summary
              ? { value: summary.last.c, change: summary.change, changePct: summary.changePct, label, reference: summary.reference, trend: summary.trend, currency }
              : null
          }
          timeframe={timeframe}
          type={chartType}
          options={chartOptions}
          formatPrice={priceFormat}
          onTimeframeChange={setTimeframe}
          onTimeframePreview={warmTimeframe}
          onTypeChange={(type) => controller.setChartType(type)}
          onOptionsChange={(patch) => store.set({ chartOptions: { ...store.get('chartOptions'), ...patch } })}
          onClose={() => {
            setFullscreen(false);
            expandRef.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}

/**
 * "Top movers": catalog stocks with the largest absolute change today, from one batched quote
 * request, refreshed every {@link REFRESH_INTERVAL_MS}.
 * @param {{ onPreview: (symbol: string) => void }} props
 */
function TopMovers({ onPreview }) {
  const { marketData } = useServices();
  /** null while loading; { error } when nothing loaded */
  const [movers, setMovers] = useState(/** @type {any[] | { error: string } | null} */ (null));
  const load = async (alive = () => true) => {
    const symbols = TICKER_SYMBOLS.filter((s) => TICKERS[s].kind === 'stock');
    // All of these resolve from a single batched request.
    const results = await Promise.allSettled(symbols.map((s) => marketData.getQuote(s)));
    if (!alive()) return;
    const quotes = results.filter((r) => r.status === 'fulfilled' && Number.isFinite(r.value?.changePct)).map((r) => r.value);
    if (!quotes.length) {
      setMovers({ error: results.find((r) => r.status === 'rejected')?.reason?.message ?? 'No quotes available.' });
      return;
    }
    quotes.sort((a, b) => Math.abs(b.changePct) - Math.abs(a.changePct));
    setMovers(quotes.slice(0, MOVER_COUNT));
  };
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    load(() => mounted.current);
    return () => {
      mounted.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketData]);
  useVisibleInterval(() => load(() => mounted.current), REFRESH_INTERVAL_MS);

  if (movers && !Array.isArray(movers)) {
    return (
      <div className="movers-grid">
        <p className="stats-unavailable">{`Top movers are unavailable: ${movers.error}`}</p>
      </div>
    );
  }
  return (
    <div className="movers-grid">
      {movers
        ? movers.map((quote) => (
            <a key={quote.symbol} className="mover-card" href={`#/stocks/${encodeURIComponent(quote.symbol)}`} onPointerEnter={() => onPreview(quote.symbol)}>
              <div className="mover-card__name">{getTicker(quote.symbol).name}</div>
              <div className="mover-card__symbol">{quote.symbol}</div>
              <div className="mover-card__price">{formatPrice(quote.price, quote.currency)}</div>
              <div className={`mover-card__change ${trendClass(quote.change)}`.trim()}>{formatPercent(quote.changePct)}</div>
            </a>
          ))
        : Array.from({ length: MOVER_COUNT }, (_, i) => <div key={i} className="mover-card mover-card--skeleton" />)}
    </div>
  );
}
