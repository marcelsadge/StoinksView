import { BaseProvider } from './BaseProvider.js';
import { readSSE } from './sse.js';
import { uid } from '../../utils/id.js';

/** @typedef {import('./BaseProvider.js').StreamEvent} StreamEvent */
/** @typedef {import('./BaseProvider.js').ChatMessage} ChatMessage */
/** @typedef {import('./BaseProvider.js').ToolSchema} ToolSchema */

/**
 * Talks to any server that implements the OpenAI chat-completions API: Ollama, LM Studio,
 * llama.cpp's llama-server, vLLM, SGLang, etc. This is the provider to use for a local Kimi model.
 *
 * With `useProxy` (and the Node server running) requests go to /api/llm/* and the server forwards
 * them to `baseUrl`, which sidesteps CORS. Otherwise the browser calls `baseUrl` directly.
 */
export class OpenAICompatibleProvider extends BaseProvider {
  /** @returns {string} The model id, or "Local model". */
  get label() {
    return this.settings.model || 'Local model';
  }

  /** @returns {boolean} Always true: tools are sent in OpenAI format (prompt-based mode is chosen in settings). */
  get supportsNativeTools() {
    return true;
  }

  /** @returns {boolean} True when requests go through the StoinksView server's `/api/llm/*` proxy. */
  get viaProxy() {
    return Boolean(this.settings.useProxy && this.deps.serverCaps?.llmProxy);
  }

  /**
   * Resolve the URL and headers for an API path, directly or via the proxy.
   * @param {string} path e.g. `/chat/completions`.
   * @returns {{ url: string, headers: Record<string, string>, base: string }} `base` is the model server URL, for error messages.
   * @throws {Error} If no base URL is configured.
   */
  #endpoint(path) {
    const base = String(this.settings.baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('Set the model server URL in the assistant settings first.');
    const headers = {};
    if (this.settings.apiKey) headers.Authorization = `Bearer ${this.settings.apiKey}`;
    if (this.viaProxy) return { url: `/api/llm${path}`, headers: { ...headers, 'X-LLM-Base-URL': base }, base };
    return { url: `${base}${path}`, headers, base };
  }

  /**
   * Model ids from `GET /models` (OpenAI `data[]` or Ollama-style `models[]`).
   * @param {AbortSignal} [signal]
   * @returns {Promise<string[]>}
   * @throws {Error} If the server can't be reached or returns an error status.
   */
  async listModels(signal) {
    const { url, headers, base } = this.#endpoint('/models');
    const response = await this.#fetch(url, { headers, signal }, base);
    const body = await response.json().catch(() => ({}));
    const models = body.data ?? body.models ?? [];
    return models.map((m) => m.id ?? m.name ?? m.model).filter(Boolean);
  }

  /**
   * `POST /chat/completions` with `stream: true`. Text and reasoning deltas are yielded as they
   * arrive; tool-call fragments are assembled and yielded once the stream ends. Servers that ignore
   * streaming and reply with one JSON document are handled too.
   * @param {object} request
   * @param {ChatMessage[]} request.messages
   * @param {ToolSchema[]} [request.tools]
   * @param {AbortSignal} [request.signal]
   * @returns {AsyncGenerator<StreamEvent>}
   * @throws {Error} With a hint when the server is unreachable, returns an error status, or reports an error in the stream.
   */
  async *streamChat({ messages, tools, signal }) {
    const { url, headers, base } = this.#endpoint('/chat/completions');
    const body = {
      model: this.settings.model || undefined,
      messages,
      stream: true,
      temperature: Number.isFinite(this.settings.temperature) ? this.settings.temperature : undefined,
    };
    if (tools?.length) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }
    if (this.settings.maxTokens > 0) body.max_tokens = this.settings.maxTokens;

    const response = await this.#fetch(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json', ...headers },
        body: JSON.stringify(body),
        signal,
      },
      base,
    );

    // Some servers ignore stream:true and answer with one JSON document.
    if (!(response.headers.get('content-type') || '').includes('text/event-stream')) {
      const json = await response.json();
      if (json.error) throw new Error(errorText(json.error));
      const choice = json.choices?.[0] ?? {};
      const message = choice.message ?? {};
      const reasoning = message.reasoning_content ?? message.reasoning;
      if (reasoning) yield { type: 'reasoning', delta: reasoning };
      if (message.content) yield { type: 'text', delta: message.content };
      for (const call of message.tool_calls ?? []) {
        yield {
          type: 'tool_call',
          call: { id: call.id || uid('call'), name: call.function?.name ?? '', arguments: argumentsText(call.function?.arguments) },
        };
      }
      yield { type: 'done', finishReason: choice.finish_reason ?? null };
      return;
    }

    const calls = new Map();
    let finishReason = null;
    for await (const data of readSSE(response)) {
      let chunk;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw new Error(errorText(chunk.error));
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta ?? choice.message ?? {};
      const reasoning = delta.reasoning_content ?? delta.reasoning;
      if (reasoning) yield { type: 'reasoning', delta: reasoning };
      if (delta.content) yield { type: 'text', delta: delta.content };
      if (Array.isArray(delta.tool_calls)) {
        delta.tool_calls.forEach((part, position) => {
          const key = Number.isInteger(part.index) ? part.index : part.id ?? position;
          const entry = calls.get(key) ?? { id: '', name: '', arguments: '' };
          if (part.id) entry.id = part.id;
          const name = part.function?.name;
          if (name && name !== entry.name) entry.name = entry.name ? entry.name + name : name;
          if (part.function?.arguments !== undefined) entry.arguments += argumentsText(part.function.arguments);
          calls.set(key, entry);
        });
      }
      if (choice.finish_reason) finishReason = choice.finish_reason;
    }
    for (const entry of calls.values()) {
      if (entry.name) yield { type: 'tool_call', call: { id: entry.id || uid('call'), name: entry.name, arguments: entry.arguments } };
    }
    yield { type: 'done', finishReason };
  }

  /**
   * `fetch` with readable errors for network failures and error statuses. Aborts are rethrown as-is.
   * @param {string} url
   * @param {RequestInit} init
   * @param {string} base Model server URL, for error messages.
   * @returns {Promise<Response>} An OK response.
   */
  async #fetch(url, init, base) {
    let response;
    try {
      response = await fetch(url, init);
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      const hint = this.viaProxy
        ? 'Check that the model server is running.'
        : 'Check that it is running and allows browser requests (CORS), or start the StoinksView Node server and enable "Route through StoinksView server".';
      throw new Error(`Couldn't reach the model server at ${base}. ${hint}`);
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let detail = text;
      try {
        detail = errorText(JSON.parse(text).error ?? JSON.parse(text));
      } catch {
        // keep raw text
      }
      throw new Error(`Model server returned HTTP ${response.status}${detail ? `: ${String(detail).slice(0, 400)}` : ''}`);
    }
    return response;
  }
}

/**
 * Tool-call arguments as a string (some servers send an object instead of a JSON string).
 * @param {unknown} value
 * @returns {string}
 */
function argumentsText(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/**
 * Readable text for an API error payload (a string or an `{ message }` / `{ error }` object).
 * @param {*} error
 * @returns {string}
 */
function errorText(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  return error.message || error.error || JSON.stringify(error);
}
