/**
 * Option pricing for the Options calculator: Black-Scholes values, implied volatility, and the
 * price × date profit/loss grid. Pure functions, no DOM.
 *
 * Model assumptions: European exercise, no dividends, a flat risk-free rate and volatility.
 * Good enough for "what if the stock is at $X on date Y" estimates; not a trading model.
 */
import { MARKET_TIMEZONE } from '../config.js';

/** Risk-free rate used for every projection (annual, continuously compounded). */
export const RISK_FREE_RATE = 0.04;
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Shares per standard equity option contract. */
export const CONTRACT_SIZE = 100;

/** @typedef {'call' | 'put'} OptionType */
/** @typedef {'buy' | 'write'} OptionSide */

/**
 * Standard normal cumulative distribution (Abramowitz & Stegun 7.1.26 via erf; error < 1e-7).
 * @param {number} x
 * @returns {number}
 */
export function normCdf(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

/**
 * Value at expiry.
 * @param {OptionType} type
 * @param {number} spot
 * @param {number} strike
 * @returns {number}
 */
export function intrinsic(type, spot, strike) {
  return type === 'call' ? Math.max(0, spot - strike) : Math.max(0, strike - spot);
}

/**
 * Black-Scholes price of one option (per share).
 * @param {OptionType} type
 * @param {number} spot Underlying price.
 * @param {number} strike
 * @param {number} years Time to expiry in years; ≤ 0 means expired (intrinsic value).
 * @param {number} rate Risk-free rate.
 * @param {number} vol Volatility as a fraction (0.6 = 60%).
 * @returns {number}
 */
export function bsPrice(type, spot, strike, years, rate, vol) {
  if (years <= 0 || vol <= 0 || spot <= 0) return intrinsic(type, spot, strike);
  const sqrtT = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (rate + (vol * vol) / 2) * years) / (vol * sqrtT);
  const d2 = d1 - vol * sqrtT;
  const discount = strike * Math.exp(-rate * years);
  return type === 'call'
    ? spot * normCdf(d1) - discount * normCdf(d2)
    : discount * normCdf(-d2) - spot * normCdf(-d1);
}

/**
 * Volatility that makes {@link bsPrice} equal `price` (bisection; price is monotonic in vol).
 * @param {OptionType} type
 * @param {number} price Observed option price per share.
 * @param {number} spot
 * @param {number} strike
 * @param {number} years
 * @param {number} [rate=RISK_FREE_RATE]
 * @returns {number | null} Null when no volatility in (0.1%, 1000%] matches (e.g. price below intrinsic).
 */
export function impliedVol(type, price, spot, strike, years, rate = RISK_FREE_RATE) {
  if (!(price > 0) || !(spot > 0) || !(years > 0)) return null;
  let lo = 0.001;
  let hi = 10;
  if (bsPrice(type, spot, strike, years, rate, lo) > price || bsPrice(type, spot, strike, years, rate, hi) < price) return null;
  for (let i = 0; i < 100; i += 1) {
    const mid = (lo + hi) / 2;
    if (bsPrice(type, spot, strike, years, rate, mid) < price) lo = mid;
    else hi = mid;
    if (hi - lo < 1e-6) break;
  }
  return (lo + hi) / 2;
}

const etParts = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TIMEZONE,
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
  weekday: 'short',
});

/**
 * Calendar fields of a moment in the market time zone.
 * @param {number} ms
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number, weekday: string }}
 */
function etFields(ms) {
  const out = /** @type {Record<string, string>} */ ({});
  for (const part of etParts.formatToParts(ms)) out[part.type] = part.value;
  return { year: +out.year, month: +out.month, day: +out.day, hour: +out.hour % 24, minute: +out.minute, weekday: out.weekday };
}

/**
 * 4:00 PM in the market time zone on a calendar date (handles EST/EDT).
 * @param {number} year
 * @param {number} month 1–12.
 * @param {number} day
 * @returns {number} Epoch ms.
 */
export function marketCloseMs(year, month, day) {
  let guess = Date.UTC(year, month - 1, day, 21, 0); // 16:00 EST
  const { hour } = etFields(guess);
  if (hour !== 16) guess -= (hour - 16) * 60 * 60 * 1000;
  return guess;
}

/**
 * When an option stops trading: 4:00 PM ET on its expiration date. Yahoo labels expirations with
 * 00:00 UTC of that date.
 * @param {number} expirationMs
 * @returns {number}
 */
export function expiryCloseMs(expirationMs) {
  const date = new Date(expirationMs);
  return marketCloseMs(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

/**
 * Years between two moments (never negative).
 * @param {number} fromMs
 * @param {number} toMs
 * @returns {number}
 */
export function yearsBetween(fromMs, toMs) {
  return Math.max(0, toMs - fromMs) / YEAR_MS;
}

/**
 * One column of the projection: a trading day's close (the first column is "now").
 * @typedef {object} ProjectionDate
 * @property {number} ms Valuation moment.
 * @property {number} year
 * @property {number} month 1–12.
 * @property {number} day
 * @property {boolean} isExpiry
 */

/**
 * Valuation dates from now to expiry: now, then each weekday close up to the expiry close.
 * Long-dated options are thinned to at most `maxColumns`, always keeping the first and last.
 * @param {number} nowMs
 * @param {number} expiryMs Expiry close (see {@link expiryCloseMs}).
 * @param {number} [maxColumns=24]
 * @returns {ProjectionDate[]}
 */
export function projectionDates(nowMs, expiryMs, maxColumns = 24) {
  const toDate = (ms, isExpiry) => ({ ms, ...pickDate(etFields(ms)), isExpiry });
  if (nowMs >= expiryMs) return [toDate(expiryMs, true)];
  /** @type {ProjectionDate[]} */
  const dates = [toDate(nowMs, false)];
  const today = etFields(nowMs);
  for (let cursor = Date.UTC(today.year, today.month - 1, today.day) + DAY_MS; ; cursor += DAY_MS) {
    const d = new Date(cursor);
    const close = marketCloseMs(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
    if (close >= expiryMs) break;
    const weekday = d.getUTCDay();
    if (weekday !== 0 && weekday !== 6) dates.push(toDate(close, false));
  }
  dates.push(toDate(expiryMs, true));
  if (dates.length <= maxColumns) return dates;

  // Too many days: keep now and expiry, and in between the first trading day of each week, then
  // of each month, then every 2, 3, 6 or 12 months — the finest spacing that fits.
  const middle = dates.slice(1, -1);
  const weekKey = (d) => Math.floor((Date.UTC(d.year, d.month - 1, d.day) / DAY_MS + 3) / 7); // Monday-based weeks
  const monthIndex = (d) => d.year * 12 + d.month - 1;
  const groupings = [weekKey, ...[1, 2, 3, 6, 12].map((n) => (d) => Math.floor(monthIndex(d) / n))];
  for (const key of groupings) {
    const firstKey = key(dates[0]);
    const lastKey = key(dates.at(-1));
    const seen = new Set([firstKey, lastKey]); // "now" and expiry already stand for their own periods
    const picked = middle.filter((d) => {
      const k = key(d);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    if (picked.length + 2 <= maxColumns) return [dates[0], ...picked, dates.at(-1)];
  }
  const picked = [];
  for (let i = 0; i < maxColumns; i += 1) picked.push(dates[Math.round((i * (dates.length - 1)) / (maxColumns - 1))]);
  return picked;
}

/**
 * @param {{ year: number, month: number, day: number }} f
 * @returns {{ year: number, month: number, day: number }}
 */
const pickDate = ({ year, month, day }) => ({ year, month, day });

/**
 * Evenly spaced stock prices from high to low, with the current price inserted as its own row.
 * @param {number} low
 * @param {number} high
 * @param {number} spot
 * @param {number} [rows=24]
 * @returns {{ price: number, isSpot: boolean }[]}
 */
export function projectionPrices(low, high, spot, rows = 24) {
  const step = (high - low) / Math.max(1, rows - 1);
  const prices = [];
  for (let i = 0; i < rows; i += 1) prices.push({ price: Math.round((high - i * step) * 100) / 100, isSpot: false });
  if (spot > low && spot < high && !prices.some((p) => Math.abs(p.price - spot) < step / 4)) {
    const index = prices.findIndex((p) => p.price < spot);
    prices.splice(index, 0, { price: spot, isSpot: true });
  } else {
    const match = prices.find((p) => Math.abs(p.price - spot) < step / 4);
    if (match) match.isSpot = true;
  }
  return prices;
}

/**
 * The position being analyzed.
 * @typedef {object} Position
 * @property {OptionType} type
 * @property {OptionSide} side Buy (long) or write (short).
 * @property {number} strike
 * @property {number} premium Price per option (per share) paid or received.
 * @property {number} contracts
 * @property {number} spot Current underlying price.
 * @property {number} expiryMs Expiry close.
 * @property {number} vol Volatility used for projections (fraction).
 */

/**
 * One grid cell.
 * @typedef {object} ProjectionCell
 * @property {number} value Option value per share.
 * @property {number} pl Position profit/loss in dollars.
 * @property {number} pct `pl` as a percent of the premium paid/received.
 */

/**
 * Profit/loss of the position at every (price, date) pair.
 * @param {Position} position
 * @param {{ low: number, high: number, nowMs?: number, rows?: number, maxColumns?: number, rate?: number }} options
 * @returns {{ dates: ProjectionDate[], prices: { price: number, isSpot: boolean }[], cells: ProjectionCell[][] }}
 *   `cells[row][column]`, rows matching `prices`, columns matching `dates`.
 */
export function buildProjection(position, { low, high, nowMs = Date.now(), rows, maxColumns, rate = RISK_FREE_RATE }) {
  const dates = projectionDates(nowMs, position.expiryMs, maxColumns);
  const prices = projectionPrices(low, high, position.spot, rows);
  const sign = position.side === 'buy' ? 1 : -1;
  const basis = position.premium * CONTRACT_SIZE * position.contracts;
  const cells = prices.map(({ price }) =>
    dates.map((date) => {
      const years = yearsBetween(date.ms, position.expiryMs);
      const value = bsPrice(position.type, price, position.strike, years, rate, position.vol);
      const pl = sign * (value - position.premium) * CONTRACT_SIZE * position.contracts;
      return { value, pl, pct: basis > 0 ? (pl / basis) * 100 : 0 };
    }),
  );
  return { dates, prices, cells };
}

/**
 * Headline numbers for the position. Infinity marks an unlimited amount.
 * @typedef {object} PositionSummary
 * @property {number} cost Premium paid (buy) or received (write), in dollars.
 * @property {number} maxRisk
 * @property {number} maxReturn
 * @property {number} breakeven Underlying price at expiry where P/L is zero.
 * @property {number} probability Chance of any profit at expiry (0–1), under the lognormal model.
 */

/**
 * @param {Position} position
 * @param {number} [nowMs=Date.now()]
 * @param {number} [rate=RISK_FREE_RATE]
 * @returns {PositionSummary}
 */
export function summarizePosition(position, nowMs = Date.now(), rate = RISK_FREE_RATE) {
  const { type, side, strike, premium, contracts, spot, vol } = position;
  const scale = CONTRACT_SIZE * contracts;
  const cost = premium * scale;
  const breakeven = type === 'call' ? strike + premium : strike - premium;
  const longMax = type === 'call' ? Infinity : Math.max(0, strike - premium) * scale;
  const maxRisk = side === 'buy' ? cost : longMax;
  const maxReturn = side === 'buy' ? longMax : cost;

  // P(S_T > breakeven) under the lognormal model; long calls and short puts profit above it.
  const years = yearsBetween(nowMs, position.expiryMs);
  let above;
  if (breakeven <= 0) above = 1;
  else if (years <= 0 || vol <= 0) above = spot > breakeven ? 1 : 0;
  else above = normCdf((Math.log(spot / breakeven) + (rate - (vol * vol) / 2) * years) / (vol * Math.sqrt(years)));
  const profitsAbove = (type === 'call') === (side === 'buy');
  return { cost, maxRisk, maxReturn, breakeven, probability: profitsAbove ? above : 1 - above };
}

/**
 * A default price range for the grid: about ±2 standard deviations of the move to expiry,
 * at least ±10% and wide enough to include the strike.
 * @param {number} spot
 * @param {number} strike
 * @param {number} vol
 * @param {number} years
 * @returns {{ low: number, high: number }}
 */
export function defaultRange(spot, strike, vol, years) {
  const spread = Math.min(0.9, Math.max(0.1, 2 * (vol || 0.5) * Math.sqrt(Math.max(years, 1 / 365))));
  let low = spot * (1 - spread);
  let high = spot * (1 + spread);
  low = Math.min(low, strike * 0.95);
  high = Math.max(high, strike * 1.05);
  const step = niceStep((high - low) / 20);
  return { low: Math.max(step, Math.floor(low / step) * step), high: Math.ceil(high / step) * step };
}

/**
 * Round a step up to 1, 2, 2.5 or 5 × a power of ten.
 * @param {number} raw
 * @returns {number}
 */
function niceStep(raw) {
  if (!(raw > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power;
}
