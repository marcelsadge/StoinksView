import { EventEmitter } from '../core/EventEmitter.js';
import { DEFAULT_WATCHLIST } from '../config.js';
import { loadJSON, saveJSON } from '../utils/storage.js';

const STORAGE_KEY = 'watchlist';

/**
 * The user's watchlist ("Lists" in Robinhood), persisted in localStorage.
 * Emits `change` `(symbols: string[])` after every add or remove.
 */
export class WatchlistService extends EventEmitter {
  /** @type {string[]} */
  #symbols;

  /** Restore the saved list, or start with {@link DEFAULT_WATCHLIST}. */
  constructor() {
    super();
    const saved = loadJSON(STORAGE_KEY, null);
    this.#symbols = Array.isArray(saved) ? saved.filter((s) => typeof s === 'string') : [...DEFAULT_WATCHLIST];
  }

  /** @returns {string[]} A copy of the watched symbols, in the order they were added. */
  list() {
    return [...this.#symbols];
  }

  /**
   * @param {string} symbol
   * @returns {boolean} True if the symbol is on the list.
   */
  has(symbol) {
    return this.#symbols.includes(symbol);
  }

  /**
   * Add a symbol to the end of the list (no-op if already there).
   * @param {string} symbol
   */
  add(symbol) {
    if (this.has(symbol)) return;
    this.#symbols.push(symbol);
    this.#commit();
  }

  /**
   * Remove a symbol (no-op if absent).
   * @param {string} symbol
   */
  remove(symbol) {
    if (!this.has(symbol)) return;
    this.#symbols = this.#symbols.filter((s) => s !== symbol);
    this.#commit();
  }

  /**
   * Add the symbol if absent, remove it if present.
   * @param {string} symbol
   */
  toggle(symbol) {
    if (this.has(symbol)) this.remove(symbol);
    else this.add(symbol);
  }

  /** Persist the list and emit `change`. */
  #commit() {
    saveJSON(STORAGE_KEY, this.#symbols);
    this.emit('change', this.list());
  }
}
