import { EventEmitter } from '../core/EventEmitter.js';
import { SEED_POSITIONS, STARTING_CASH } from '../config.js';
import { loadJSON, saveJSON } from '../utils/storage.js';
import { createRng } from '../utils/random.js';
import { formatPrice, formatShares, roundTo } from '../utils/format.js';
import { uid } from '../utils/id.js';
import { valueAtTime } from './marketData/seriesUtils.js';

/** @typedef {import('./marketData/MarketDataService.js').MarketDataService} MarketDataService */
/** @typedef {import('./marketData/seriesUtils.js').Bar} Bar */
/** @typedef {import('./marketData/seriesUtils.js').Session} Session */

/**
 * Shares held of one symbol.
 * @typedef {object} Position
 * @property {number} shares Share count (fractional shares allowed, six decimals).
 * @property {number} avgCost Average price paid per share.
 */

/**
 * A filled paper-trading order.
 * @typedef {object} Order
 * @property {string} id Unique id.
 * @property {number} at Fill time (epoch milliseconds).
 * @property {'buy' | 'sell'} side
 * @property {string} symbol
 * @property {number} shares
 * @property {number} price Fill price per share.
 * @property {number} total Cost (buy) or proceeds (sell), rounded to cents.
 */

/**
 * Persisted account state.
 * @typedef {object} PortfolioState
 * @property {number} cash Buying power.
 * @property {Record<string, Position>} positions Positions by symbol.
 * @property {Order[]} orders Newest first, at most 100.
 * @property {boolean} seeded Whether the starter positions were created.
 * @property {'live' | 'simulated'} [seededWith] Which price mode the starter positions were priced in.
 */

/**
 * Portfolio value over time, shaped like a price series.
 * @typedef {object} ValueSeries
 * @property {Bar[]} points Account value (cash + holdings) at each bar time.
 * @property {number} reference Value at the start of the range (previous close on 1D).
 * @property {number} value Latest value.
 * @property {Session | null} session Regular session window on 1D.
 * @property {'live' | 'simulated' | null} source Null when there are no holdings.
 * @property {{ symbol: string, shares: number, lastPrice: number }[]} [holdings] Holdings with their latest prices.
 */

const STORAGE_KEY = 'portfolio';
const EPSILON = 1e-9;

/** @type {(value: number) => number} Round money to cents. */
const roundCents = (value) => roundTo(value, 2);
/** @type {(value: number) => number} Round a share count to six decimals. */
const roundShares = (value) => roundTo(value, 6);

/** @returns {PortfolioState} A new account with starting cash and nothing else. */
function freshState() {
  return { cash: STARTING_CASH, positions: {}, orders: [], seeded: false };
}

/**
 * Paper-trading account: buying power, positions and order history, persisted in localStorage.
 * Emits `change` (no arguments) whenever anything changes.
 */
export class PortfolioService extends EventEmitter {
  /** @type {PortfolioState} */
  #state;
  /** @type {Promise<void> | null} */
  #seeding = null;

  /** Restore the saved account, or start a fresh one. */
  constructor() {
    super();
    const saved = loadJSON(STORAGE_KEY, {});
    this.#state = { ...freshState(), ...(saved && typeof saved === 'object' ? saved : {}) };
  }

  /** @returns {number} Buying power in USD. */
  get cash() {
    return this.#state.cash;
  }

  /** @returns {Order[]} Order history, newest first. */
  get orders() {
    return this.#state.orders;
  }

  /** @returns {Array<Position & { symbol: string }>} Every open position. */
  positions() {
    return Object.entries(this.#state.positions).map(([symbol, position]) => ({ symbol, ...position }));
  }

  /**
   * @param {string} symbol
   * @returns {Position | null} The position, or null if none is held.
   */
  getPosition(symbol) {
    return this.#state.positions[symbol] ?? null;
  }

  /**
   * First run only: hand the user a few starter positions so the home page has something to show.
   * Starter positions created from simulated prices are re-created at real prices (unless the user
   * has already traded), so their cost basis isn't wildly off.
   * @param {MarketDataService} marketData Prices the starter positions.
   * @returns {Promise<void>} Resolves when seeding is done (or wasn't needed); never rejects.
   */
  ensureSeeded(marketData) {
    const staleSeed =
      this.#state.seeded && marketData.mode === 'live' && this.#state.seededWith !== 'live' && this.#state.orders.length === 0;
    if (this.#state.seeded && !staleSeed) return Promise.resolve();
    this.#seeding ??= this.#seed(marketData).finally(() => {
      this.#seeding = null;
    });
    return this.#seeding;
  }

  /**
   * Buy shares at a price, paying from buying power.
   * @param {string} symbol
   * @param {number} shares Share count (rounded to six decimals).
   * @param {number} price Price per share.
   * @returns {Order} The recorded order.
   * @throws {Error} With a user-facing message for a non-positive amount or price, or insufficient buying power.
   */
  buy(symbol, shares, price) {
    const qty = roundShares(shares);
    if (!(qty > 0)) throw new Error('Enter an amount greater than zero.');
    if (!(price > 0)) throw new Error('No market price is available right now.');
    const cost = roundCents(qty * price);
    if (cost > this.#state.cash + EPSILON) {
      throw new Error(`Not enough buying power. You have ${formatPrice(this.#state.cash)} available.`);
    }
    const existing = this.#state.positions[symbol] ?? { shares: 0, avgCost: 0 };
    const totalShares = roundShares(existing.shares + qty);
    const avgCost = (existing.shares * existing.avgCost + qty * price) / totalShares;
    this.#state.positions[symbol] = { shares: totalShares, avgCost };
    this.#state.cash = roundCents(this.#state.cash - cost);
    return this.#record({ side: 'buy', symbol, shares: qty, price, total: cost });
  }

  /**
   * Sell shares at a price, adding the proceeds to buying power.
   * @param {string} symbol
   * @param {number} shares Share count (rounded to six decimals).
   * @param {number} price Price per share.
   * @returns {Order} The recorded order.
   * @throws {Error} With a user-facing message for a non-positive amount or price, or more shares than held.
   */
  sell(symbol, shares, price) {
    const qty = roundShares(shares);
    const position = this.#state.positions[symbol];
    if (!(qty > 0)) throw new Error('Enter an amount greater than zero.');
    if (!(price > 0)) throw new Error('No market price is available right now.');
    if (!position || qty > position.shares + EPSILON) {
      throw new Error(`You only have ${formatShares(position?.shares ?? 0)} shares of ${symbol}.`);
    }
    const proceeds = roundCents(qty * price);
    const remaining = roundShares(position.shares - qty);
    if (remaining <= EPSILON) delete this.#state.positions[symbol];
    else this.#state.positions[symbol] = { ...position, shares: remaining };
    this.#state.cash = roundCents(this.#state.cash + proceeds);
    return this.#record({ side: 'sell', symbol, shares: qty, price, total: proceeds });
  }

  /** Wipe the account back to starting cash (starter positions are created again on next load). */
  reset() {
    this.#state = freshState();
    this.#commit();
  }

  /**
   * Value of current holdings (plus cash) over a timeframe, shaped like a price series. Every holding
   * must load: a partial portfolio would show a wrong value, so any failure rejects.
   * @param {MarketDataService} marketData
   * @param {string} timeframeId
   * @param {object} [options]
   * @param {AbortSignal} [options.signal] Stops waiting for the price data.
   * @returns {Promise<ValueSeries>}
   * @throws {Error} If any holding's bars fail to load or are empty.
   */
  async getValueSeries(marketData, timeframeId, { signal } = {}) {
    const cash = this.cash;
    const holdings = this.positions();
    if (holdings.length === 0) return { points: [], reference: cash, value: cash, session: null, source: null };
    const parts = await Promise.all(
      holdings.map(async (holding) => ({ holding, series: await marketData.getSeries(holding.symbol, timeframeId, { signal }) })),
    );

    if (parts.some(({ series }) => !series.points.length)) throw new Error('Some of your positions have no price data for this range.');
    const base = parts.reduce((a, b) => (b.series.points.length > a.series.points.length ? b : a)).series;
    const points = base.points.map(({ t }) => {
      let value = cash;
      for (const { holding, series } of parts) value += holding.shares * valueAtTime(series.points, t);
      return { t, o: value, h: value, l: value, c: value, v: 0 };
    });
    let reference = cash;
    for (const { holding, series } of parts) {
      reference += holding.shares * (Number.isFinite(series.previousClose) ? series.previousClose : series.points[0].o);
    }
    const latest = parts.map(({ holding, series }) => ({ symbol: holding.symbol, shares: holding.shares, lastPrice: series.points.at(-1).c }));
    return { points, reference, value: points.at(-1).c, session: base.session ?? null, source: base.source, holdings: latest };
  }

  /**
   * Create the starter positions at current prices, with cost bases a little off the price so the
   * portfolio shows gains and losses. Leaves the account unseeded if no price could be loaded.
   * @param {MarketDataService} marketData
   * @returns {Promise<void>}
   */
  async #seed(marketData) {
    const rng = createRng('stoinks:seed-portfolio');
    const results = await Promise.allSettled(SEED_POSITIONS.map(({ symbol }) => marketData.getQuote(symbol)));
    const positions = {};
    SEED_POSITIONS.forEach(({ symbol, shares }, index) => {
      const quote = results[index].status === 'fulfilled' ? results[index].value : null;
      if (quote?.price > 0) positions[symbol] = { shares, avgCost: roundCents(quote.price * (0.78 + rng.next() * 0.3)) };
    });
    if (!Object.keys(positions).length) return; // no prices yet; try again next time
    this.#state.positions = positions;
    this.#state.seeded = true;
    this.#state.seededWith = marketData.mode;
    this.#commit();
  }

  /**
   * Add an order to the history (keeping the latest 100) and save.
   * @param {Omit<Order, 'id' | 'at'>} order
   * @returns {Order}
   */
  #record(order) {
    const entry = { id: uid('ord'), at: Date.now(), ...order };
    this.#state.orders = [entry, ...this.#state.orders].slice(0, 100);
    this.#commit();
    return entry;
  }

  /** Persist the state and emit `change`. */
  #commit() {
    saveJSON(STORAGE_KEY, this.#state);
    this.emit('change');
  }
}
