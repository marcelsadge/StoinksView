import { useEffect } from 'react';
import { trendClass } from './Icon.jsx';
import { useFlash } from '../app/hooks.js';
import { formatChange, formatPrice } from '../utils/format.js';

/**
 * Numbers shown in the header.
 * @typedef {object} PriceSummary
 * @property {number} value Price (NaN shows "—").
 * @property {number} change Change from the baseline.
 * @property {number} changePct Change in percent.
 * @property {string} label e.g. "Today" or "Past year".
 */

/**
 * Big name + price + "+$1.23 (+0.65%) Today" block at the top of a page.
 * @param {object} props
 * @param {string} [props.title] Company name above the price; hidden when empty.
 * @param {import('react').ReactNode} [props.titleAccessory] Shown at the right end of the title's row (e.g. a symbol toggle).
 * @param {boolean} [props.loading] Skeleton placeholders instead of numbers.
 * @param {PriceSummary | null} props.summary Default (non-hover) numbers.
 * @param {{ value: number, change: number, changePct: number } | null} [props.preview] The value under the chart cursor while scrubbing.
 * @param {string} [props.currency] ISO code for formatting (USD when empty).
 * @param {{ direction: number, seq: number } | null} [props.tick] Latest live tick: pulses the price green or red when `seq` changes.
 * @param {import('../services/marketData/seriesUtils.js').ExtendedQuote | null} [props.extended] Pre-market / after-hours price.
 * @param {import('../services/marketData/StockFutures.js').FuturesQuote | null} [props.futures] 24/7 futures price.
 */
export function PriceHeader({ title = '', titleAccessory = null, loading = false, summary, preview = null, currency, tick = null, extended = null, futures = null }) {
  const cur = currency || 'USD';
  const flash = useFlash();
  const previewing = Boolean(preview);
  const { flash: pulse } = flash;
  useEffect(() => {
    if (tick && !previewing) pulse(tick.direction);
    // Only a new tick pulses, not the end of a preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick?.seq, pulse]);

  const shown = preview ? { ...preview, label: '' } : summary;
  const { value = NaN, change = NaN, changePct = NaN, label = '' } = shown ?? {};
  const titleEl = (
    <h1 className="price-header__title" hidden={!title}>
      {title}
    </h1>
  );
  return (
    <section className={`price-header${loading ? ' is-loading' : ''}`}>
      {titleAccessory ? (
        <div className="price-header__title-row">
          {titleEl}
          {titleAccessory}
        </div>
      ) : (
        titleEl
      )}
      <div className="price-header__value-row">
        <div key={flash.key} className={`price-header__value ${previewing ? '' : flash.className}`.trim()}>
          {shown ? formatPrice(value, cur) : ' '}
        </div>
        <SessionPrice className="price-header__extended" quote={extended} currency={cur} label={extended?.session === 'pre' ? 'Pre-market' : 'After hours'} />
        <SessionPrice
          className="price-header__extended price-header__futures"
          quote={futures}
          currency={cur}
          label="Futures"
          title={
            futures
              ? `Perpetual futures on Hyperliquid${[futures.venue, futures.market].filter(Boolean).length ? ` (${[futures.venue, futures.market].filter(Boolean).join(' · ')})` : ''}, trading 24/7. ` +
                'Change is vs. the last regular-session price.'
              : undefined
          }
        />
      </div>
      <div className="price-header__change-row">
        <span className={`price-header__change ${trendClass(change ?? 0)}`}>{Number.isFinite(change) ? formatChange(change, changePct, cur) : ''}</span>
        <span className="price-header__label">{label ?? ''}</span>
      </div>
    </section>
  );
}

/**
 * Smaller price + change + label next to the main price (extended hours or futures); hidden when null.
 * @param {{ className: string, quote: { price: number, change: number, changePct: number } | null, currency: string, label: string, title?: string }} props
 */
function SessionPrice({ className, quote, currency, label, title }) {
  return (
    <div className={className} hidden={!quote} title={title}>
      {quote ? (
        <>
          <span className="price-header__extended-price">{formatPrice(quote.price, currency)}</span>
          <span className={`price-header__change ${trendClass(quote.change)}`}>{formatChange(quote.change, quote.changePct, currency)}</span>
          <span className="price-header__label">{label}</span>
        </>
      ) : null}
    </div>
  );
}
