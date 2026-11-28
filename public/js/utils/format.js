import { MARKET_TIMEZONE } from '../config.js';

/**
 * Number and date formatting in Robinhood's style: "$1,234.56", "+$1.23 (+0.65%)", "10:35 AM ET".
 */

const currencyFormatters = new Map();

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

/** Penny stocks get four decimals, everything else two. */
export function priceDigits(value) {
  return Math.abs(value) > 0 && Math.abs(value) < 1 ? 4 : 2;
}

export function formatPrice(value, currency = 'USD') {
  if (!Number.isFinite(value)) return '—';
  try {
    return currencyFormatter(currency || 'USD', priceDigits(value)).format(value);
  } catch {
    return `$${value.toFixed(priceDigits(value))}`;
  }
}

/** Price-axis tick label: whole units when ticks are ≥ 1 apart ("$1,500"), cents otherwise. */
export function formatAxisPrice(value, step, currency = 'USD') {
  if (!Number.isFinite(value)) return '';
  const digits = step >= 1 ? 0 : step >= 0.01 ? 2 : 4;
  try {
    return currencyFormatter(currency || 'USD', digits).format(value);
  } catch {
    return value.toFixed(digits);
  }
}

export function formatSignedPrice(delta, currency = 'USD') {
  if (!Number.isFinite(delta)) return '—';
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  return sign + formatPrice(Math.abs(delta), currency);
}

export function formatPercent(pct, { signed = true } = {}) {
  if (!Number.isFinite(pct)) return '—';
  const sign = pct > 0 && signed ? '+' : pct < 0 ? '-' : '';
  return `${sign}${Math.abs(pct).toFixed(2)}%`;
}

/** "+$1.23 (+0.65%)" */
export function formatChange(delta, pct, currency = 'USD') {
  return `${formatSignedPrice(delta, currency)} (${formatPercent(pct)})`;
}

const compactFormatter = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

export function formatCompact(value) {
  return Number.isFinite(value) ? compactFormatter.format(value) : '—';
}

export function formatShares(value) {
  if (!Number.isFinite(value)) return '—';
  return value.toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export function roundTo(value, digits = 2) {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function roundPrice(value) {
  return Number.isFinite(value) ? roundTo(value, priceDigits(value)) : null;
}

const dateFormat = (options) => new Intl.DateTimeFormat('en-US', { timeZone: MARKET_TIMEZONE, ...options });
const DATE_FORMATS = {
  time: dateFormat({ hour: 'numeric', minute: '2-digit' }),
  dayTime: dateFormat({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
  date: dateFormat({ month: 'short', day: 'numeric', year: 'numeric' }),
  monthDay: dateFormat({ month: 'short', day: 'numeric' }),
  monthYear: dateFormat({ month: 'short', year: 'numeric' }),
  year: dateFormat({ year: 'numeric' }),
};

/** Label shown above the crosshair while scrubbing the chart. */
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

/** Short tick labels for the optional time axis. */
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
