import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getTimeframe } from '../config.js';
import { getTicker } from '../data/tickers.js';
import { indicatorOverlaySpecs } from '../chart/overlays.js';
import { formatChartTime, formatCompact, formatPrice } from '../utils/format.js';
import { useServices } from '../app/context.js';
import { useEmitterValue, useEmitterVersion, useStoreValue } from '../app/hooks.js';
import { Icon } from '../components/Icon.jsx';
import { PriceHeader } from '../components/PriceHeader.jsx';
import { ListsPanel } from '../components/ListsPanel.jsx';
import { MovingAveragesPanel } from '../components/MovingAveragesPanel.jsx';
import { ChartControls, ChartFrame, TimeframeBar } from '../components/chart/ChartBits.jsx';
import { FullscreenChart } from '../components/chart/FullscreenChart.jsx';
import { OverlayLegend } from '../components/chart/OverlayLegend.jsx';
import { RsiPane } from '../components/chart/RsiPane.jsx';
import { StockChartView } from '../components/chart/StockChartView.jsx';
import { useChartData } from '../components/chart/useChartData.js';

/** @typedef {import('../services/marketData/seriesUtils.js').Quote} Quote */
/** @typedef {import('../services/marketData/MarketDataService.js').StockStats} StockStats */

/** The badge says "Real-time" while the last tick is younger than this. */
const LIVE_BADGE_WINDOW_MS = 90_000;
/** Labels of the Key statistics grid. */
const STAT_LABELS = ['Open', 'High today', 'Low today', 'Previous close', 'Volume', 'Avg. volume (30D)', '52 Week high', '52 Week low'];
const DISCLAIMER =
  'Market data from Yahoo Finance and TradingView; real-time where available. StoinksView is for analysis only, and nothing here is financial advice.';

/**
 * Stock detail page (#/stocks/:symbol). The chart only appears once real bars have loaded: until
 * then it shows a skeleton, and on failure an error with Retry. Real-time ticks then update the
 * price, the chart's newest bar, the stats and the moving averages in place. Everything the chart shows
 * comes from the store, so changes made by the AI assistant (through ChartController) appear here.
 * @param {{ symbol: string }} props Upper-case ticker from the route.
 */
export function StockPage({ symbol }) {
  const { store, marketData, watchlist, controller } = useServices();
  const info = useMemo(() => getTicker(symbol), [symbol]);
  const timeframe = useStoreValue('timeframe');
  const chartType = useStoreValue('chartType');
  const chartOptions = useStoreValue('chartOptions');
  const overlays = useStoreValue('overlays');
  const indicators = useStoreValue('indicators');
  const indicatorSettings = useStoreValue('indicatorSettings');
  const watched = useEmitterValue(watchlist, 'change', () => watchlist.has(symbol));
  useEmitterVersion(marketData, 'stream-status'); // re-render the source badge

  const specs = useMemo(
    () => [...controller.overlaysFor(symbol), ...indicatorOverlaySpecs(indicators, indicatorSettings)],
    // `overlays` is what overlaysFor reads from the store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [controller, symbol, overlays, indicators, indicatorSettings],
  );

  const [quote, setQuote] = useState(/** @type {Quote | null} */ (null));
  const [extended, setExtended] = useState(null);
  const [futures, setFutures] = useState(null);
  /** undefined: loading · null: unavailable */
  const [stats, setStats] = useState(/** @type {StockStats | null | undefined} */ (undefined));

  /** Moving-average comparison price and extended-hours line. */
  const applyQuote = useCallback((next) => {
    if (!next) return;
    setQuote(next);
    setExtended(next.extended);
  }, []);

  /** Load the quote and the key statistics. Failures are quiet. */
  const alive = useRef(true);
  const loadQuoteAndStats = useCallback(async () => {
    try {
      applyQuote(await marketData.getQuote(symbol));
    } catch {
      // the chart area explains what went wrong
    }
    // After the quote, so the quote's (older) extended price can't overwrite this one.
    const [ext, fut] = await Promise.all([marketData.getExtended(symbol), marketData.getFutures(symbol)]);
    if (!alive.current) return;
    setExtended(ext);
    setFutures(fut);
    try {
      const next = await marketData.getStats(symbol);
      if (alive.current) setStats(next);
    } catch {
      if (alive.current) setStats((current) => current ?? null);
    }
  }, [marketData, symbol, applyQuote]);

  useEffect(() => {
    alive.current = true;
    loadQuoteAndStats();
    return () => {
      alive.current = false;
    };
  }, [loadQuoteAndStats]);

  const data = useChartData({
    symbol,
    specs,
    showReference: chartOptions.showPreviousClose,
    detectNotFound: true,
    prefetch: true,
    onRefresh: loadQuoteAndStats,
    onLive: (next) => {
      applyQuote(next);
      // A tick also moves the day's statistics.
      setStats((current) =>
        current ? { ...current, high: next.dayHigh ?? current.high, low: next.dayLow ?? current.low, volume: next.volume ?? current.volume } : current,
      );
    },
  });
  const { feed, series, summary, status, failed, refreshFailed, notFound, tick } = data;

  const [chart, setChart] = useState(null);
  const [hover, setHover] = useState(null);
  const [fullscreen, setFullscreen] = useState(false);
  const expandRef = useRef(null);

  const currency = series?.currency;
  const priceFormat = (value) => formatPrice(value, currency);
  const setChartOptions = (patch) => store.set({ chartOptions: { ...store.get('chartOptions'), ...patch } });
  const setTimeframe = (next) => store.set({ timeframe: next });
  const warmTimeframe = (next) => marketData.warm(symbol, next);

  const label = series ? getTimeframe(series.timeframe).changeLabel : '';
  const headerSummary = summary
    ? { value: summary.last.c, change: summary.change, changePct: summary.changePct, label }
    : failed || notFound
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
  const title = info.unknown ? series?.name || symbol : info.name;

  return (
    <div className="page page--stock" data-trend={summary?.trend ?? 'up'}>
      <div className="page__main">
        <PriceHeader
          title={title}
          loading={!headerSummary}
          summary={headerSummary}
          preview={preview}
          currency={currency}
          tick={tick}
          extended={extended}
          futures={futures}
        />
        <div className="page-message" hidden={!notFound}>
          {notFound ?? ''}
        </div>
        <div className="chart-section" hidden={Boolean(notFound)}>
          <OverlayLegend specs={specs} chart={chart} formatPrice={priceFormat} onRemove={(id) => controller.removeOverlay(id)} onClear={() => controller.clearOverlays()} />
          <ChartFrame status={status} onRetry={data.retry}>
            <StockChartView feed={feed} formatPrice={priceFormat} type={chartType} options={chartOptions} onHover={setHover} onChart={setChart} />
            <SourceBadge symbol={symbol} kind={info.kind} series={series} quote={quote} refreshFailed={refreshFailed} />
            <button className="chart-expand" type="button" title="Full screen chart" aria-label="Open full screen chart" ref={expandRef} onClick={() => setFullscreen(true)}>
              <Icon name="expand" size={16} />
            </button>
          </ChartFrame>
          <TimeframeBar
            active={timeframe}
            onChange={setTimeframe}
            onPreview={warmTimeframe}
            trailing={<ChartControls type={chartType} options={chartOptions} onTypeChange={(type) => controller.setChartType(type)} onOptionsChange={setChartOptions} />}
          />
          <RsiPane chart={chart} />
        </div>
        <section className="section section--ma">
          <MovingAveragesPanel symbol={symbol} price={quote?.price} />
        </section>
        <AboutSection symbol={symbol} info={info} />
        <section className="section">
          <h2 className="section__title">Key statistics</h2>
          <StatsGrid stats={stats} />
        </section>
        <p className="page-disclaimer">{DISCLAIMER}</p>
      </div>
      <aside className="page__side">
        <div className="side-stack">
          <button className="btn btn--outline btn--block" type="button" onClick={() => watchlist.toggle(symbol)}>
            {watched ? 'Remove from Watchlist' : 'Add to Watchlist'}
          </button>
          <ListsPanel onPreview={(s) => marketData.warm(s, store.get('timeframe'))} />
        </div>
      </aside>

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
          onOptionsChange={setChartOptions}
          onRemoveOverlay={(id) => controller.removeOverlay(id)}
          onClearOverlays={() => controller.clearOverlays()}
          onClose={() => {
            setFullscreen(false);
            expandRef.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Data source badge on the chart: "Real-time", "as of …", or "Simulated", plus "refresh failed".
 * @param {{ symbol: string, kind: string | undefined, series: import('../services/marketData/seriesUtils.js').Series | null, quote: Quote | null, refreshFailed: boolean }} props
 */
function SourceBadge({ symbol, kind, series, quote, refreshFailed }) {
  const { marketData } = useServices();
  if (!series) return <span className="data-badge" hidden />;
  const live = series.source === 'live' && Date.now() - marketData.lastTickAt(symbol) < LIVE_BADGE_WINDOW_MS;
  // Rates and crypto come from TradingView (see server/tradingViewMarket.js), everything else from Yahoo.
  const provider = kind === 'rate' || kind === 'crypto' ? 'TradingView' : 'Yahoo Finance';
  let text;
  if (series.source !== 'live') text = 'Simulated prices (offline demo)';
  else if (live) text = `Real-time · ${provider}`;
  else text = `${provider} · as of ${formatChartTime(quote?.time ?? series.marketTime ?? series.points.at(-1)?.t, '1W')}`;
  if (refreshFailed) text += ' · refresh failed';
  return <span className={`data-badge${live ? ' is-live' : ''}`}>{text}</span>;
}

/**
 * Key statistics grid.
 * @param {{ stats: StockStats | null | undefined }} props `undefined` shows a loading skeleton; `null` shows "unavailable".
 */
function StatsGrid({ stats }) {
  if (stats === null) {
    return (
      <div className="stats-grid">
        <p className="stats-unavailable">Statistics are unavailable right now.</p>
      </div>
    );
  }
  const price = (value) => formatPrice(value, stats?.currency);
  const values = stats
    ? [
        price(stats.open),
        price(stats.high),
        price(stats.low),
        price(stats.previousClose),
        formatCompact(stats.volume),
        formatCompact(stats.avgVolume),
        price(stats.high52),
        price(stats.low52),
      ]
    : [];
  return (
    <div className="stats-grid">
      {STAT_LABELS.map((label, i) => (
        <div className="stat" key={label}>
          <div className="stat__label">{label}</div>
          {stats ? <div className="stat__value">{values[i]}</div> : <div className="stat__value skeleton-text">{' '}</div>}
        </div>
      ))}
    </div>
  );
}

/**
 * "About" section from the ticker catalog.
 * @param {{ symbol: string, info: ReturnType<typeof getTicker> }} props
 */
function AboutSection({ symbol, info }) {
  const facts = [
    ['Sector', info.sector],
    ['Headquarters', info.headquarters],
    [info.kind === 'etf' ? 'Inception' : 'Founded', info.founded],
  ].filter(([, value]) => value);
  return (
    <section className="section">
      <h2 className="section__title">About</h2>
      <p className="about__text">{info.description ?? `No company profile is available for ${symbol} yet.`}</p>
      {facts.length ? (
        <div className="stats-grid">
          {facts.map(([label, value]) => (
            <div className="stat" key={label}>
              <div className="stat__label">{label}</div>
              <div className="stat__value">{String(value)}</div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}
