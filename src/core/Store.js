import { EventEmitter } from './EventEmitter.js';

/**
 * Tiny observable state container. State is treated as immutable: `set` shallow-merges a patch and
 * emits `change:<key>` for every key whose value changed, plus one general `change` event.
 *
 * Events:
 * - `change:<key>` `(value, previousValue)` for each changed key.
 * - `change` `(state, changedKeys)` once per {@link Store#set} that changed anything.
 */
export class Store extends EventEmitter {
  /** @type {Record<string, any>} */
  #state;

  /**
   * @param {Record<string, any>} [initialState] Starting state (shallow-copied).
   */
  constructor(initialState = {}) {
    super();
    this.#state = { ...initialState };
  }

  /**
   * The current state object. Treat it as read-only; use {@link Store#set} to change it.
   * @returns {Record<string, any>}
   */
  get state() {
    return this.#state;
  }

  /**
   * Read one key.
   * @param {string} key State key.
   * @returns {any} The current value, or `undefined`.
   */
  get(key) {
    return this.#state[key];
  }

  /**
   * Shallow-merge a patch into the state. Keys whose value is unchanged (`Object.is`) emit nothing.
   * @param {Record<string, any>} patch Keys and their new values.
   */
  set(patch) {
    const previous = this.#state;
    const changed = Object.keys(patch).filter((key) => !Object.is(previous[key], patch[key]));
    if (changed.length === 0) return;
    this.#state = { ...previous, ...patch };
    for (const key of changed) this.emit(`change:${key}`, this.#state[key], previous[key]);
    this.emit('change', this.#state, changed);
  }

  /**
   * Replace one key with a value computed from its current value.
   * @param {string} key State key.
   * @param {(current: any) => any} updater Returns the new value; must not mutate `current`.
   */
  update(key, updater) {
    this.set({ [key]: updater(this.#state[key]) });
  }

  /**
   * Subscribe to a single key.
   * @param {string} key State key.
   * @param {(value: any, previousValue: any) => void} listener Called after the key changes.
   * @returns {() => void} Unsubscribe function.
   */
  watch(key, listener) {
    return this.on(`change:${key}`, listener);
  }
}
