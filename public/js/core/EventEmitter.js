/**
 * Minimal publish/subscribe helper shared by the store, services and UI widgets.
 */
export class EventEmitter {
  #listeners = new Map();

  /** Subscribe to an event. Returns an unsubscribe function. */
  on(event, listener) {
    let set = this.#listeners.get(event);
    if (!set) {
      set = new Set();
      this.#listeners.set(event, set);
    }
    set.add(listener);
    return () => this.off(event, listener);
  }

  once(event, listener) {
    const off = this.on(event, (...args) => {
      off();
      listener(...args);
    });
    return off;
  }

  off(event, listener) {
    this.#listeners.get(event)?.delete(listener);
  }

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
