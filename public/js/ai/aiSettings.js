import { EventEmitter } from '../core/EventEmitter.js';
import { loadJSON, saveJSON } from '../utils/storage.js';

/**
 * Assistant configuration, saved in localStorage.
 * @typedef {object} AISettingsValues
 * @property {string} providerId Registered provider id: `mock` (demo) or `openai-compatible`.
 * @property {string} preset Id from {@link LLM_PRESETS} that filled in `baseUrl`.
 * @property {string} baseUrl Model server's OpenAI-compatible base URL, e.g. `http://127.0.0.1:11434/v1`.
 * @property {string} model Model id sent with each request.
 * @property {string} apiKey Sent as a Bearer token when set.
 * @property {number} temperature Sampling temperature.
 * @property {number} maxTokens Response token limit; 0 means the server default.
 * @property {boolean} useProxy Route model requests through the StoinksView server (avoids CORS).
 * @property {'native' | 'prompt'} toolMode Native function calling, or tool calls written as `<tool_call>` text.
 * @property {'auto' | 'ask'} approvalMode Apply chart changes immediately, or wait for Apply/Reject.
 * @property {boolean} includeContext Put the current chart's description in the system prompt.
 * @property {number} maxSteps Most model turns per user message (each turn may call tools).
 */

/**
 * Common local model servers and their default OpenAI-compatible endpoints.
 * @type {Array<{ id: string, label: string, baseUrl: string }>}
 */
export const LLM_PRESETS = [
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
  { id: 'llamacpp', label: 'llama.cpp server', baseUrl: 'http://127.0.0.1:8080/v1' },
  { id: 'vllm', label: 'vLLM / SGLang', baseUrl: 'http://127.0.0.1:8000/v1' },
  { id: 'custom', label: 'Custom', baseUrl: '' },
];

/** @type {Readonly<AISettingsValues>} */
export const DEFAULT_AI_SETTINGS = Object.freeze({
  providerId: 'mock',
  preset: 'ollama',
  baseUrl: 'http://127.0.0.1:11434/v1',
  model: 'kimi-k3',
  apiKey: '',
  temperature: 0.3,
  maxTokens: 0,
  useProxy: true,
  toolMode: 'native', // 'native' function calling, or 'prompt' (tool calls written as <tool_call> text)
  approvalMode: 'auto', // 'auto' applies chart changes immediately, 'ask' waits for Apply/Reject
  includeContext: true,
  maxSteps: 8,
});

const STORAGE_KEY = 'ai-settings';

/**
 * Assistant settings persisted in this browser. Emits `change` `(settings: AISettingsValues)` with
 * the new values after every update or reset.
 */
export class AISettings extends EventEmitter {
  /** @type {AISettingsValues} */
  #values;

  /** Restore saved settings over the defaults. */
  constructor() {
    super();
    const saved = loadJSON(STORAGE_KEY, {});
    this.#values = { ...DEFAULT_AI_SETTINGS, ...(saved && typeof saved === 'object' ? saved : {}) };
  }

  /** @returns {AISettingsValues} A copy of the current values. */
  get() {
    return { ...this.#values };
  }

  /**
   * Merge, save and announce changes.
   * @param {Partial<AISettingsValues>} patch
   */
  update(patch) {
    this.#values = { ...this.#values, ...patch };
    saveJSON(STORAGE_KEY, this.#values);
    this.emit('change', this.get());
  }

  /** Restore the defaults (and save them). */
  reset() {
    this.#values = { ...DEFAULT_AI_SETTINGS };
    saveJSON(STORAGE_KEY, this.#values);
    this.emit('change', this.get());
  }
}
