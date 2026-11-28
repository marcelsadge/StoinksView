/**
 * Detects whether the page is served by the StoinksView Node server (which adds the live market
 * data and LLM proxy endpoints) or by a plain static server.
 */

/**
 * What the server serving this page supports.
 * @typedef {object} ServerCapabilities
 * @property {boolean} server The StoinksView Node server answered `/api/health`.
 * @property {boolean} market Real market data routes are available.
 * @property {boolean} llmProxy The `/api/llm/*` model proxy is available.
 */

/** @type {Promise<ServerCapabilities> | null} */
let probe = null;

/**
 * Probe `/api/health` once (2.5 s timeout); later calls share the same result.
 * @returns {Promise<ServerCapabilities>} Never rejects; everything is false when the probe fails.
 */
export function getServerCapabilities() {
  if (!probe) {
    const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(2500) : undefined;
    probe = fetch('/api/health', { cache: 'no-store', signal })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => ({
        server: Boolean(body?.ok),
        market: Boolean(body?.ok && body.features?.market),
        llmProxy: Boolean(body?.ok && body.features?.llm),
      }))
      .catch(() => ({ server: false, market: false, llmProxy: false }));
  }
  return probe;
}
