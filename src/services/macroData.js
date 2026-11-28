import { MACRO_SERIES } from '../config.js';

/**
 * Economic series for the `macro_series` chart indicators (e.g. Global M2), loaded from the
 * StoinksView server and shared by every page. They change monthly, so each is fetched at most once
 * per its `refreshMs`.
 */

/** @typedef {Array<{ t: number, v: number }>} MacroPoints Oldest first; `t` in epoch ms. */

/** @type {Map<string, { points: MacroPoints, fetchedAt: number }>} */
const cache = new Map();
/** @type {Map<string, Promise<MacroPoints>>} */
const inflight = new Map();

/**
 * Points of an economic series.
 * @param {string} source Key of {@link MACRO_SERIES}, e.g. `global-m2`.
 * @returns {Promise<MacroPoints>}
 * @throws {Error} For an unknown source, or when the server can't provide the series.
 */
export function getMacroSeries(source) {
  const config = MACRO_SERIES[source];
  if (!config) return Promise.reject(new Error(`Unknown macro series "${source}".`));
  const entry = cache.get(source);
  if (entry && Date.now() - entry.fetchedAt < config.refreshMs) return Promise.resolve(entry.points);
  if (!inflight.has(source)) {
    const request = fetch(config.url, { cache: 'no-store' })
      .then(async (response) => {
        const body = await response.json().catch(() => null);
        if (!response.ok) throw new Error(body?.error || `Request failed (${response.status})`);
        const points = Array.isArray(body?.points) ? body.points.filter((p) => Number.isFinite(p?.t) && Number.isFinite(p?.v)) : [];
        cache.set(source, { points, fetchedAt: Date.now() });
        return points;
      })
      .finally(() => inflight.delete(source));
    inflight.set(source, request);
  }
  return inflight.get(source);
}

/**
 * Load the series the given overlay specs need and hand each to `apply`. Failures are quiet (logged):
 * the indicator just doesn't draw.
 * @param {import('../chart/overlays.js').OverlaySpec[]} specs
 * @param {(source: string, points: MacroPoints) => void} apply
 */
export function loadMacroSeriesFor(specs, apply) {
  const sources = new Set(specs.filter((s) => s.type === 'macro_series').map((s) => s.source));
  for (const source of sources) {
    getMacroSeries(source)
      .then((points) => apply(source, points))
      .catch((error) => console.warn(`[macro] Couldn't load ${source}:`, error.message));
  }
}
