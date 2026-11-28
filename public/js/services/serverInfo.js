/**
 * Detects whether the page is served by the StoinksView Node server (which adds the live market
 * data and LLM proxy endpoints) or by a plain static server.
 */
let probe = null;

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
