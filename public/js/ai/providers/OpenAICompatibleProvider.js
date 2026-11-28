import { BaseProvider } from './BaseProvider.js';
import { readSSE } from './sse.js';
import { uid } from '../../utils/id.js';

/**
 * Talks to any server that implements the OpenAI chat-completions API: Ollama, LM Studio,
 * llama.cpp's llama-server, vLLM, SGLang, etc. This is the provider to use for a local Kimi model.
 *
 * With `useProxy` (and the Node server running) requests go to /api/llm/* and the server forwards
 * them to `baseUrl`, which sidesteps CORS. Otherwise the browser calls `baseUrl` directly.
 */
export class OpenAICompatibleProvider extends BaseProvider {
  get label() {
    return this.settings.model || 'Local model';
  }

  get supportsNativeTools() {
    return true;
  }

  get viaProxy() {
    return Boolean(this.settings.useProxy && this.deps.serverCaps?.llmProxy);
  }

  #endpoint(path) {
    const base = String(this.settings.baseUrl || '').trim().replace(/\/+$/, '');
    if (!base) throw new Error('Set the model server URL in the assistant settings first.');
    const headers = {};
    if (this.settings.apiKey) headers.Authorization = `Bearer ${this.settings.apiKey}`;
    if (this.viaProxy) return { url: `/api/llm${path}`, headers: { ...headers, 'X-LLM-Base-URL': base }, base };
    return { url: `${base}${path}`, headers, base };
  }

  async listModels(signal) {
    const { url, headers, base } = this.#endpoint('/models');
    const response = await this.#fetch(url, { headers, signal }, base);
    const body = await response.json().catch(() => ({}));
    const models = body.data ?? body.models ?? [];
    return models.map((m) => m.id ?? m.name ?? m.model).filter(Boolean);
  }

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

function argumentsText(value) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function errorText(error) {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  return error.message || error.error || JSON.stringify(error);
}
