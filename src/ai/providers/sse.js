/**
 * Reads a Server-Sent Events response body and yields each `data:` payload (as a string),
 * stopping at the OpenAI-style "[DONE]" sentinel. If the consumer stops early, the body is cancelled.
 * @param {Response} response A `text/event-stream` response.
 * @returns {AsyncGenerator<string>} Each event's data, trimmed; empty data lines are skipped.
 */
export async function* readSSE(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let finished = false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        if (data) yield data;
      }
    }
    const tail = buffer.trim();
    if (tail.startsWith('data:')) {
      const data = tail.slice(5).trim();
      if (data && data !== '[DONE]') yield data;
    }
    finished = true;
  } finally {
    if (!finished) {
      try {
        await reader.cancel();
      } catch {
        // stream already closed or errored
      }
    }
  }
}
