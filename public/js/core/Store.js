import { EventEmitter } from './EventEmitter.js';

/**
 * Tiny observable state container. State is treated as immutable: `set` shallow-merges a patch and
 * emits `change:<key>` for every key whose value changed, plus one general `change` event.
 */
export class Store extends EventEmitter {
  #state;

  constructor(initialState = {}) {
    super();
    this.#state = { ...initialState };
  }

  get state() {
    return this.#state;
  }

  get(key) {
    return this.#state[key];
  }

  set(patch) {
    const previous = this.#state;
    const changed = Object.keys(patch).filter((key) => !Object.is(previous[key], patch[key]));
    if (changed.length === 0) return;
    this.#state = { ...previous, ...patch };
    for (const key of changed) this.emit(`change:${key}`, this.#state[key], previous[key]);
    this.emit('change', this.#state, changed);
  }

  update(key, updater) {
    this.set({ [key]: updater(this.#state[key]) });
  }

  /** Subscribe to a single key. Returns an unsubscribe function. */
  watch(key, listener) {
    return this.on(`change:${key}`, listener);
  }
}
