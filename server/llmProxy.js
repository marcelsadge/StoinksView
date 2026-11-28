import { readBody, sendJson } from './httpUtils.js';

/**
 * /api/llm/<path> → <X-LLM-Base-URL>/<path>
 * Forwards chat requests to your local model server (Ollama, LM Studio, llama.cpp, vLLM, …) and
 * streams the response back. Going through this proxy means the model server doesn't need CORS.
 */
/** Request headers passed through to the model server; everything else is dropped. */
const FORWARDED_HEADERS = ['content-type', 'authorization', 'accept'];

/**
 * Forward a request to the model server named by `X-LLM-Base-URL` and stream the response back.
 * The upstream request is cancelled if the browser disconnects.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {URL} url Parsed request URL (path after `/api/llm` is appended to the base URL).
 * @returns {Promise<void>}
 */
export async function handleLlmProxy(req, res, url) {
  const base = String(req.headers['x-llm-base-url'] ?? '').trim();
  if (!base) return sendJson(res, 400, { error: 'Missing X-LLM-Base-URL header.' });

  let target;
  try {
    target = new URL(base.replace(/\/+$/, '') + url.pathname.slice('/api/llm'.length) + url.search);
  } catch {
    return sendJson(res, 400, { error: `Invalid model server URL: ${base}` });
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    return sendJson(res, 400, { error: 'Model server URL must start with http:// or https://' });
  }

  const headers = {};
  for (const name of FORWARDED_HEADERS) if (req.headers[name]) headers[name] = req.headers[name];
  let body;
  try {
    body = req.method === 'GET' || req.method === 'HEAD' ? undefined : await readBody(req);
  } catch (error) {
    return sendJson(res, error.status ?? 400, { error: error.message });
  }

  const controller = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) controller.abort(); // browser pressed Stop or navigated away
  });

  let upstream;
  try {
    upstream = await fetch(target, { method: req.method, headers, body, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) return;
    const reason = error.cause?.code || error.cause?.message || error.message;
    return sendJson(res, 502, { error: `Could not reach the model server at ${target.origin} (${reason}). Is it running?` });
  }

  res.writeHead(upstream.status, {
    'Content-Type': upstream.headers.get('content-type') || 'application/json',
    'Cache-Control': 'no-cache',
    'X-Accel-Buffering': 'no',
  });
  if (!upstream.body) {
    res.end();
    return;
  }
  const reader = upstream.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } catch (error) {
    if (!controller.signal.aborted) console.error('[llm-proxy] stream interrupted:', error.message);
    res.destroy();
  }
}
