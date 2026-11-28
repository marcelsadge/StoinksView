/**
 * Minimal publish/subscribe helper shared by the store, services and UI widgets.
 * Listener errors are caught and logged so one bad listener can't break the others.
 */
export class EventEmitter {
  /** @type {Map<string, Set<Function>>} */
  #listeners = new Map();

  /**
   * Subscribe to an event.
   * @param {string} event Event name.
   * @param {(...args: any[]) => void} listener Called with the arguments passed to {@link EventEmitter#emit}.
   * @returns {() => void} Unsubscribe function.
   */
  on(event, listener) {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(listener);
    return () => this.off(event, listener);
  }

  /**
   * Subscribe to the next occurrence of an event only.
   * @param {string} event Event name.
   * @param {(...args: any[]) => void} listener Called once, then removed.
   * @returns {() => void} Unsubscribe function (cancels the listener if it hasn't fired yet).
   */
  once(event, listener) {
    const off = this.on(event, (...args) => {
      off();
      listener(...args);
    });
    return off;
  }

  /**
   * Remove a listener added with {@link EventEmitter#on}.
   * @param {string} event Event name.
   * @param {Function} listener The same function that was subscribed.
   */
  off(event, listener) {
    this.#listeners.get(event)?.delete(listener);
  }

  /**
   * Call every listener of an event synchronously, in subscription order.
   * @param {string} event Event name.
   * @param {...any} args Arguments forwarded to each listener.
   */
  emit(event, ...args) {
    const set = this.#listeners.get(event);
    if (!set) return;
    for (const listener of [...set]) {
      try {
        listener(...args);
      } catch (error) {
        console.error(`[EventEmitter] "${event}" listener failed:`, error);
      }
    }
  }
}
