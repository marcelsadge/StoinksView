import { memo, useEffect, useRef, useState } from 'react';
import { REFRESH_INTERVAL_MS } from '../config.js';
import { getTicker } from '../data/tickers.js';
import { formatPercent, formatPrice } from '../utils/format.js';
import { useServices } from '../app/context.js';
import { useEmitterValue, useFlash, useVisibleInterval } from '../app/hooks.js';
import { trendClass } from './Icon.jsx';
import { Sparkline } from './Sparkline.jsx';

/** @typedef {import('../services/marketData/seriesUtils.js').Quote} Quote */

/**
 * A row's data: the latest quote (or a failure), and whether it came from a real-time tick.
 * @typedef {{ quote: Quote | null, failed: boolean, live: boolean }} RowState
 */

/**
 * Right-hand "Watchlist" card. All rows load through one batched quote request, then follow
 * real-time ticks. Rows show a skeleton until real data arrives; quotes refresh every
 * {@link REFRESH_INTERVAL_MS} while the tab is visible.
 * @param {{ onPreview?: (symbol: string) => void }} props `onPreview`: a row was hovered (preload its chart).
 */
export function ListsPanel({ onPreview }) {
  const { watchlist, marketData } = useServices();
  const symbols = useEmitterValue(watchlist, 'change', () => watchlist.list());
  const [rows, setRows] = useState(/** @type {Record<string, RowState>} */ ({}));
  const symbolsKey = symbols.join(',');
  const listRef = useRef(symbols);
  listRef.current = symbols;

  /** Re-request every row's quote (served from cache when fresh). */
  const refresh = () => {
    for (const symbol of listRef.current) {
      marketData
        .getQuote(symbol)
        .then((quote) => {
          if (Number.isFinite(quote?.price)) setRows((r) => ({ ...r, [symbol]: { quote, failed: false, live: false } }));
        })
        .catch(() => setRows((r) => ({ ...r, [symbol]: { quote: null, failed: true, live: false } })));
    }
  };

  // Follow the listed symbols' ticks, and load their quotes whenever the list changes.
  useEffect(() => {
    const off = marketData.watch(listRef.current, ({ symbol, quote }) => {
      if (Number.isFinite(quote?.price)) setRows((r) => ({ ...r, [symbol]: { quote, failed: false, live: true } }));
    });
    refresh();
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketData, symbolsKey]);
  useVisibleInterval(refresh, REFRESH_INTERVAL_MS);

  return (
    <div className="lists-card">
      <div className="lists-card__header">Watchlist</div>
      {symbols.length ? (
        symbols.map((symbol) => <WatchRow key={symbol} symbol={symbol} row={rows[symbol]} onPreview={onPreview} />)
      ) : (
        <p className="lists-card__empty">Add stocks from their pages to follow them here.</p>
      )}
    </div>
  );
}

/**
 * One row, linking to the stock page. A real-time tick that moves the price flashes it.
 * @param {{ symbol: string, row: RowState | undefined, onPreview?: (symbol: string) => void }} props
 */
const WatchRow = memo(function WatchRow({ symbol, row, onPreview }) {
  const flash = useFlash();
  const last = useRef(/** @type {number | null} */ (null));
  const quote = row?.quote;
  const price = quote?.price;
  const { flash: pulse } = flash;
  useEffect(() => {
    if (!Number.isFinite(price)) return;
    if (row?.live && last.current !== null && price !== last.current) pulse(price > last.current ? 1 : -1);
    last.current = price;
  }, [price, row, pulse]);

  let priceText = ' ';
  if (quote) priceText = formatPrice(quote.price, quote.currency);
  else if (row?.failed) priceText = '—';
  return (
    <a className="list-row" href={`#/stocks/${encodeURIComponent(symbol)}`} onPointerEnter={() => onPreview?.(symbol)}>
      <div className="list-row__info">
        <span className="list-row__symbol">{symbol}</span>
        <span className="list-row__subtitle">{getTicker(symbol).name}</span>
      </div>
      <Sparkline points={quote?.spark} reference={quote?.previousClose} />
      <div className="list-row__quote">
        <span key={flash.key} className={`list-row__price${row ? '' : ' skeleton-text'} ${flash.className}`.trim()}>
          {priceText}
        </span>
        <span className={`list-row__change ${quote ? trendClass(quote.change ?? 0) : ''}`.trim()}>{quote ? formatPercent(quote.changePct) : ''}</span>
      </div>
    </a>
  );
});
