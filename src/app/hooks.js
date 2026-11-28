import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useServices } from './context.js';

/**
 * Subscribe to one key of the app store; re-renders when it changes.
 * @param {string} key State key, e.g. `timeframe`.
 * @returns {any} The current value.
 */
export function useStoreValue(key) {
  const { store } = useServices();
  const subscribe = useCallback((onChange) => store.watch(key, onChange), [store, key]);
  return useSyncExternalStore(subscribe, () => store.get(key));
}

/**
 * Follow a value that an EventEmitter announces with an event.
 * @template T
 * @param {import('../core/EventEmitter.js').EventEmitter} emitter
 * @param {string} event Event name, e.g. `change`.
 * @param {() => T} read Reads the current value (called on mount and after every event).
 * @returns {T}
 */
export function useEmitterValue(emitter, event, read) {
  const readRef = useLatest(read);
  const [value, setValue] = useState(read);
  useEffect(() => {
    setValue(readRef.current());
    return emitter.on(event, () => setValue(readRef.current()));
  }, [emitter, event, readRef]);
  return value;
}

/**
 * Re-render whenever an emitter fires an event (for views that read the emitter directly).
 * @param {import('../core/EventEmitter.js').EventEmitter} emitter
 * @param {string} event
 * @returns {number} A counter that changes on every event.
 */
export function useEmitterVersion(emitter, event) {
  const [version, setVersion] = useState(0);
  useEffect(() => emitter.on(event, () => setVersion((v) => v + 1)), [emitter, event]);
  return version;
}

/**
 * A ref that always holds the latest value, for callbacks that outlive a render (timers,
 * subscriptions) and must not go stale.
 * @template T
 * @param {T} value
 * @returns {import('react').RefObject<T>}
 */
export function useLatest(value) {
  const ref = useRef(value);
  useLayoutEffect(() => {
    ref.current = value;
  });
  return ref;
}

/**
 * Brief green/red pulse on a value: call `flash(direction)` and give the element `key={flash.key}`
 * and `className={flash.className}` (remounting the element restarts the CSS animation).
 * @returns {{ key: number, className: string, flash: (direction: number) => void }}
 */
export function useFlash() {
  const [state, setState] = useState({ key: 0, className: '' });
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const flash = useCallback((direction) => {
    if (!direction) return;
    setState((s) => ({ key: s.key + 1, className: direction > 0 ? 'flash-up' : 'flash-down' }));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState((s) => ({ ...s, className: '' })), 700);
  }, []);
  return { ...state, flash };
}

/**
 * Close something when the user presses outside an element or hits Escape.
 * @param {import('react').RefObject<HTMLElement | null>} ref The element that counts as inside.
 * @param {boolean} active Only listen while true (e.g. while a menu is open).
 * @param {() => void} onDismiss
 * @param {{ escape?: boolean }} [options] `escape: false` ignores the Escape key.
 */
export function useDismiss(ref, active, onDismiss, { escape = true } = {}) {
  const dismiss = useLatest(onDismiss);
  useEffect(() => {
    if (!active) return undefined;
    const onPointer = (event) => {
      if (ref.current && !ref.current.contains(event.target)) dismiss.current();
    };
    const onKey = (event) => {
      if (escape && event.key === 'Escape') dismiss.current();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [ref, active, escape, dismiss]);
}

/**
 * Run a callback every `ms` while the tab is visible.
 * @param {() => void} callback
 * @param {number} ms
 */
export function useVisibleInterval(callback, ms) {
  const latest = useLatest(callback);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (!document.hidden) latest.current();
    }, ms);
    return () => window.clearInterval(timer);
  }, [ms, latest]);
}
