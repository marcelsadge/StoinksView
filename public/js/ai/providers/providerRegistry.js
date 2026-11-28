import { MockProvider } from './MockProvider.js';
import { OpenAICompatibleProvider } from './OpenAICompatibleProvider.js';

/**
 * Available model providers. To plug in a different backend (e.g. a native Kimi or llama.cpp API),
 * write a class extending BaseProvider and register it here; it then appears in the settings panel.
 */
const providers = new Map();

export function registerProvider(id, { label, description, create }) {
  providers.set(id, { id, label, description, create });
}

export function listProviders() {
  return [...providers.values()];
}

export function getProviderInfo(id) {
  return providers.get(id) ?? providers.get('mock');
}

export function createProvider(settings, deps = {}) {
  return getProviderInfo(settings.providerId).create(settings, deps);
}

registerProvider('mock', {
  label: 'Demo model (offline)',
  description: 'Built-in rule-based stand-in for trying the assistant without a real LLM.',
  create: (settings, deps) => new MockProvider(settings, deps),
});

registerProvider('openai-compatible', {
  label: 'Local model (OpenAI-compatible API)',
  description: 'Ollama, LM Studio, llama.cpp, vLLM or any server with /v1/chat/completions. Use this for Kimi.',
  create: (settings, deps) => new OpenAICompatibleProvider(settings, deps),
});
