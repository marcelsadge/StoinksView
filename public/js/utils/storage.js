/**
 * localStorage wrapper. Storage can be unavailable (private windows, blocked site data), so every
 * access is guarded and callers always get a usable fallback.
 */
/** Namespace prepended to every key so the app's entries don't collide with others on the origin. */
const PREFIX = 'stoinks:';

/**
 * Read and parse a stored JSON value. The stored value isn't validated, so callers check its shape.
 * @param {string} key Key without the `stoinks:` prefix.
 * @param {*} fallback Returned when the key is missing, unreadable or not valid JSON.
 * @returns {any} The stored value, or `fallback`.
 */
export function loadJSON(key, fallback) {
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * Store a value as JSON. Failures (quota, blocked storage) are ignored.
 * @param {string} key Key without the `stoinks:` prefix.
 * @param {unknown} value Any JSON-serializable value.
 */
export function saveJSON(key, value) {
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Storage full or blocked; the app keeps working with in-memory state.
  }
}

/**
 * Delete a stored value. Failures are ignored.
 * @param {string} key Key without the `stoinks:` prefix.
 */
export function removeKey(key) {
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    // ignore
  }
}
