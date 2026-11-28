/** @typedef {import('./seriesUtils.js').Quote} Quote */
/** @typedef {import('./LiveDataSource.js').QuoteBatchResult} QuoteBatchResult */

/**
 * Collects quote requests made in the same task and sends them as one batched request (the
 * DataLoader pattern). A page that asks for 15 quotes from 15 components makes a single HTTP call;
 * duplicate symbols share one promise.
 */
export class QuoteBatcher {
  /** @type {Map<string, { promise: Promise<Quote>, resolve: (quote: Quote) => void, reject: (error: Error) => void }>} */
  #queue = new Map();
  #scheduled = false;

  /**
   * @param {(symbols: string[]) => Promise<QuoteBatchResult>} fetchBatch Loads one batch of quotes.
   * @param {object} [options]
   * @param {number} [options.maxBatchSize=60] Largest number of symbols sent in one request; bigger
   *   batches are split into parallel requests.
   */
  constructor(fetchBatch, { maxBatchSize = 60 } = {}) {
    this.fetchBatch = fetchBatch;
    this.maxBatchSize = maxBatchSize;
  }

  /**
   * Queue a symbol for the next batch.
   * @param {string} symbol Ticker symbol.
   * @returns {Promise<Quote>} Rejects with `status` 404 for an unknown symbol, 502 when its upstream
   *   request failed, or the batch request's own error.
   */
  load(symbol) {
    const pending = this.#queue.get(symbol);
    if (pending) return pending.promise;
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.#queue.set(symbol, { promise, resolve, reject });
    if (!this.#scheduled) {
      this.#scheduled = true;
      setTimeout(() => this.#flush(), 0); // after the current task, so sibling components join in
    }
    return promise;
  }

  /** Send everything queued so far, in chunks of `maxBatchSize`, and settle each symbol's promise. */
  #flush() {
    this.#scheduled = false;
    const batch = this.#queue;
    this.#queue = new Map();
    const symbols = [...batch.keys()];
    for (let i = 0; i < symbols.length; i += this.maxBatchSize) {
      const chunk = symbols.slice(i, i + this.maxBatchSize);
      this.fetchBatch(chunk).then(
        (result) => {
          for (const symbol of chunk) {
            const quote = result?.quotes?.[symbol];
            if (quote) {
              batch.get(symbol).resolve(quote);
              continue;
            }
            const failure = result?.failed?.[symbol];
            const error = new Error(failure ?? `We couldn't find a stock with the symbol "${symbol}".`);
            error.status = failure ? 502 : 404;
            batch.get(symbol).reject(error);
          }
        },
        (error) => {
          for (const symbol of chunk) batch.get(symbol).reject(error);
        },
      );
    }
  }
}
