import { EventEmitter } from '../core/EventEmitter.js';
import { loadJSON, saveJSON } from '../utils/storage.js';

/** Common local model servers and their default OpenAI-compatible endpoints. */
export const LLM_PRESETS = [
  { id: 'ollama', label: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1' },
  { id: 'lmstudio', label: 'LM Studio', baseUrl: 'http://127.0.0.1:1234/v1' },
  { id: 'llamacpp', label: 'llama.cpp server', baseUrl: 'http://127.0.0.1:8080/v1' },
  { id: 'vllm', label: 'vLLM / SGLang', baseUrl: 'http://127.0.0.1:8000/v1' },
  { id: 'custom', label: 'Custom', baseUrl: '' },
];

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

/** Assistant settings persisted in this browser. Emits 'change' with the new values. */
export class AISettings extends EventEmitter {
  #values;

  constructor() {
    super();
    const saved = loadJSON(STORAGE_KEY, {});
    this.#values = { ...DEFAULT_AI_SETTINGS, ...(saved && typeof saved === 'object' ? saved : {}) };
  }

  get() {
    return { ...this.#values };
  }

  update(patch) {
    this.#values = { ...this.#values, ...patch };
    saveJSON(STORAGE_KEY, this.#values);
    this.emit('change', this.get());
  }

  reset() {
    this.#values = { ...DEFAULT_AI_SETTINGS };
    saveJSON(STORAGE_KEY, this.#values);
    this.emit('change', this.get());
  }
}
