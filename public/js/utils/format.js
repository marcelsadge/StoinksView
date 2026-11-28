import { MARKET_TIMEZONE } from '../config.js';

/**
 * Number and date formatting in Robinhood's style: "$1,234.56", "+$1.23 (+0.65%)", "10:35 AM ET".
 */

/** @type {Map<string, Intl.NumberFormat>} */
const currencyFormatters = new Map();

/**
 * Cached `Intl.NumberFormat` for a currency and fixed number of decimals.
 * @param {string} currency ISO 4217 code, e.g. `USD`.
 * @param {number} digits Decimal places.
 * @returns {Intl.NumberFormat}
 * @throws {RangeError} If the currency code is invalid.
 */
function currencyFormatter(currency, digits) {
  const key = `${currency}:${digits}`;
  if (!currencyFormatters.has(key)) {
    currencyFormatters.set(
      key,
      new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }),
    );
  }
  return currencyFormatters.get(key);
}

/**
 * Decimal places to show for a price: penny stocks get four, everything else two.
 * @param {number} value Price.
 * @returns {2 | 4}
 */
export function priceDigits(value) {
  return Math.abs(value) > 0 && Math.abs(value) < 1 ? 4 : 2;
}

/**
 * Pseudo-currency for instruments quoted in percent (Treasury yields, interest rates): their
 * "prices" are formatted like "4.936%" instead of as money.
 */
export const PERCENT_UNIT = '%';

/**
 * Format a price as currency, e.g. "$1,234.56", or as a percent ("4.936%") for {@link PERCENT_UNIT}.
 * @param {number} value Price.
 * @param {string} [currency='USD'] ISO currency code or `%`; invalid codes fall back to a plain "$".
 * @returns {string} The formatted price, or "—" for a non-finite value.
 */
export function formatPrice(value, currency = 'USD') {
  if (!Number.isFinite(value)) return '—';
  if (currency === PERCENT_UNIT) return `${value.toFixed(3)}%`;
  try {
    return currencyFormatter(currency || 'USD', priceDigits(value)).format(value);
  } catch {
    return `$${value.toFixed(priceDigits(value))}`;
  }
}

/**
 * Price-axis tick label: whole units when ticks are ≥ 1 apart ("$1,500"), cents otherwise.
 * @param {number} value Tick value.
 * @param {number} step Distance between adjacent ticks; decides the number of decimals.
 * @param {string} [currency='USD'] ISO currency code.
 * @returns {string} The label, or an empty string for a non-finite value.
 */
export function formatAxisPrice(value, step, currency = 'USD') {
  if (!Number.isFinite(value)) return '';
  const digits = step >= 1 ? 0 : step >= 0.01 ? 2 : 4;
  if (currency === PERCENT_UNIT) return `${value.toFixed(Math.min(digits, 3))}%`;
  try {
    return currencyFormatter(currency || 'USD', digits).format(value);
  } catch {
    return value.toFixed(digits);
  }
}

/**
 * Format a price change with an explicit sign, e.g. "+$1.23" or "-$0.40".
 * @param {number} delta Change in price.
 * @param {string} [currency='USD'] ISO currency code.
 * @returns {string} The formatted change, or "—" for a non-finite value.
 */
export function formatSignedPrice(delta, currency = 'USD') {
  if (!Number.isFinite(delta)) return '—';
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  return sign + formatPrice(Math.abs(delta), currency);
}

/**
 * Format a percentage with two decimals, e.g. "+0.65%".
 * @param {number} pct Percent value (0.65 means 0.65%).
 * @param {object} [options]
 * @param {boolean} [options.signed=true] Prefix positive values with "+".
 * @returns {string} The formatted percentage, or "—" for a non-finite value.
 */
export function formatPercent(pct, { signed = true } = {}) {
  if (!Number.isFinite(pct)) return '—';
  const sign = pct > 0 && signed ? '+' : pct < 0 ? '-' : '';
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

/**
 * Robinhood's change line: "+$1.23 (+0.65%)".
 * @param {number} delta Change in price.
 * @param {number} pct Change in percent.
 * @param {string} [currency='USD'] ISO currency code.
 * @returns {string}
 */
export function formatChange(delta, pct, currency = 'USD') {
  return `${formatSignedPrice(delta, currency)} (${formatPercent(pct)})`;
}

const compactFormatter = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

/**
 * Short form for large numbers, e.g. 22680000 → "22.68M".
 * @param {number} value
 * @returns {string} The compact number, or "—" for a non-finite value.
 */
export function formatCompact(value) {
  return Number.isFinite(value) ? compactFormatter.format(value) : '—';
}

/**
 * Share count with up to six decimals (fractional shares), e.g. "1,250.5".
 * @param {number} value
 * @returns {string} The share count, or "—" for a non-finite value.
 */
export function formatShares(value) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

/**
 * Round to a fixed number of decimals.
 * @param {number} value
 * @param {number} [digits=2] Decimal places.
 * @returns {number} The rounded value; non-finite values are returned unchanged.
 */
export function roundTo(value, digits = 2) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * Round a price to the decimals it is displayed with (see {@link priceDigits}).
 * @param {number} value
 * @returns {number | null} The rounded price, or null for a non-finite value.
 */
export function roundPrice(value) {
  return Number.isFinite(value) ? roundTo(value, priceDigits(value)) : null;
}

/**
 * Date formatter in the market time zone.
 * @param {Intl.DateTimeFormatOptions} options
 * @returns {Intl.DateTimeFormat}
 */
const dateFormat = (options) => new Intl.DateTimeFormat('en-US', { timeZone: MARKET_TIMEZONE, ...options });
const DATE_FORMATS = {
  time: dateFormat({ hour: 'numeric', minute: '2-digit' }),
  dayTime: dateFormat({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  date: dateFormat({ month: 'short', day: 'numeric', year: 'numeric' }),
  monthDay: dateFormat({ month: 'short', day: 'numeric' }),
  monthYear: dateFormat({ month: 'short', year: 'numeric' }),
  year: dateFormat({ year: 'numeric' }),
};

/**
 * Label shown above the crosshair while scrubbing the chart, e.g. "10:35 AM ET" on 1D.
 * @param {number} ms Bar time (epoch milliseconds).
 * @param {string} timeframeId Timeframe id; decides how much of the date to show.
 * @returns {string}
 */
export function formatChartTime(ms, timeframeId) {
  switch (timeframeId) {
    case '1D':
      return `${DATE_FORMATS.time.format(ms)} ET`;
    case '1W':
    case '1M':
      return `${DATE_FORMATS.dayTime.format(ms)} ET`;
    case 'MAX':
      return DATE_FORMATS.monthYear.format(ms);
    default:
      return DATE_FORMATS.date.format(ms);
  }
}

/**
 * Short tick labels for the optional time axis.
 * @param {number} ms Tick time (epoch milliseconds).
 * @param {string} timeframeId Timeframe id.
 * @returns {string}
 */
export function formatAxisTime(ms, timeframeId) {
  switch (timeframeId) {
    case '1D':
      return DATE_FORMATS.time.format(ms);
    case '5Y':
      return DATE_FORMATS.monthYear.format(ms);
    case 'MAX':
      return DATE_FORMATS.year.format(ms);
    default:
      return DATE_FORMATS.monthDay.format(ms);
  }
}
