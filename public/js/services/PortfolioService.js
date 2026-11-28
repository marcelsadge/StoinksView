import { EventEmitter } from '../core/EventEmitter.js';
import { SEED_POSITIONS, STARTING_CASH } from '../config.js';
import { loadJSON, saveJSON } from '../utils/storage.js';
import { createRng } from '../utils/random.js';
import { formatPrice, formatShares, roundTo } from '../utils/format.js';
import { uid } from '../utils/id.js';
import { valueAtTime } from './marketData/seriesUtils.js';

const STORAGE_KEY = 'portfolio';
const EPSILON = 1e-9;

const roundCents = (value) => roundTo(value, 2);
const roundShares = (value) => roundTo(value, 6);

function freshState() {
  return { cash: STARTING_CASH, positions: {}, orders: [], seeded: false };
}

/**
 * Paper-trading account: buying power, positions and order history, persisted in localStorage.
 * Emits 'change' whenever anything changes.
 */
export class PortfolioService extends EventEmitter {
  #state;
  #seeding = null;

  constructor() {
    super();
    const saved = loadJSON(STORAGE_KEY, {});
    this.#state = { ...freshState(), ...(saved && typeof saved === 'object' ? saved : {}) };
  }

  get cash() {
    return this.#state.cash;
  }

  get orders() {
    return this.#state.orders;
  }

  positions() {
    return Object.entries(this.#state.positions).map(([symbol, position]) => ({ symbol, ...position }));
  }

  getPosition(symbol) {
    return this.#state.positions[symbol] ?? null;
  }

  /**
   * First run only: hand the user a few starter positions so the home page has something to show.
   * Starter positions created from simulated prices are re-created at real prices (unless the user
   * has already traded), so their cost basis isn't wildly off.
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

  reset() {
    this.#state = freshState();
    this.#commit();
  }

  /**
   * Value of current holdings (plus cash) over a timeframe, shaped like a price series. Every holding
   * must load: a partial portfolio would show a wrong value, so any failure rejects.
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

  #record(order) {
    const entry = { id: uid('ord'), at: Date.now(), ...order };
    this.#state.orders = [entry, ...this.#state.orders].slice(0, 100);
    this.#commit();
    return entry;
  }

  #commit() {
    saveJSON(STORAGE_KEY, this.#state);
    this.emit('change');
  }
}
