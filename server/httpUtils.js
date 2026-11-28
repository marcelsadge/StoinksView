/** Small HTTP helpers shared by the server modules. */

/** @typedef {import('node:http').IncomingMessage} IncomingMessage */
/** @typedef {import('node:http').ServerResponse} ServerResponse */

/**
 * Send a JSON response (never cached).
 * @param {ServerResponse} res
 * @param {number} status HTTP status.
 * @param {unknown} body Serialized with `JSON.stringify`.
 */
export function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

/**
 * Read a whole request body.
 * @param {IncomingMessage} req
 * @param {number} [limitBytes=5242880] Maximum size (5 MB).
 * @returns {Promise<Buffer>}
 * @throws {Error} With `status: 413` (and the request destroyed) if the body is too large.
 */
export function readBody(req, limitBytes = 5 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/**
 * The API is meant for this app only: reject requests that a browser marks as coming from another
 * site, so other web pages can't use the proxies through your browser.
 * @param {IncomingMessage} req
 * @returns {boolean} False for cross-site browser requests (by `Sec-Fetch-Site` or `Origin`).
 */
export function isSameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin GETs and non-browser clients (curl) send no Origin
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}
