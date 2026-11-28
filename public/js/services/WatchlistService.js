import { EventEmitter } from '../core/EventEmitter.js';
import { DEFAULT_WATCHLIST } from '../config.js';
import { loadJSON, saveJSON } from '../utils/storage.js';

const STORAGE_KEY = 'watchlist';

/** The user's watchlist ("Lists" in Robinhood), persisted in localStorage. Emits 'change'. */
export class WatchlistService extends EventEmitter {
  #symbols;

  constructor() {
    super();
    const saved = loadJSON(STORAGE_KEY, null);
    this.#symbols = Array.isArray(saved) ? saved.filter((s) => typeof s === 'string') : [...DEFAULT_WATCHLIST];
  }

  list() {
    return [...this.#symbols];
  }

  has(symbol) {
    return this.#symbols.includes(symbol);
  }

  add(symbol) {
    if (this.has(symbol)) return;
    this.#symbols.push(symbol);
    this.#commit();
  }

  remove(symbol) {
    if (!this.has(symbol)) return;
    this.#symbols = this.#symbols.filter((s) => s !== symbol);
    this.#commit();
  }

  toggle(symbol) {
    if (this.has(symbol)) this.remove(symbol);
    else this.add(symbol);
  }

  #commit() {
    saveJSON(STORAGE_KEY, this.#symbols);
    this.emit('change', this.list());
  }
}
