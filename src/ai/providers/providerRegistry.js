import { MockProvider } from './MockProvider.js';
import { OpenAICompatibleProvider } from './OpenAICompatibleProvider.js';

/**
 * Available model providers. To plug in a different backend (e.g. a native Kimi or llama.cpp API),
 * write a class extending BaseProvider and register it here; it then appears in the settings panel.
 */

/** @typedef {import('./BaseProvider.js').BaseProvider} BaseProvider */
/** @typedef {import('./BaseProvider.js').ProviderDeps} ProviderDeps */
/** @typedef {import('../aiSettings.js').AISettingsValues} AISettingsValues */

/**
 * A registered provider.
 * @typedef {object} ProviderInfo
 * @property {string} id Stored in the settings as `providerId`.
 * @property {string} label Shown in the provider dropdown.
 * @property {string} description Shown under the dropdown.
 * @property {(settings: AISettingsValues, deps: ProviderDeps) => BaseProvider} create Factory.
 */

/** @type {Map<string, ProviderInfo>} */
const providers = new Map();

/**
 * Add (or replace) a provider.
 * @param {string} id Unique id.
 * @param {Omit<ProviderInfo, 'id'>} info
 */
export function registerProvider(id, { label, description, create }) {
  providers.set(id, { id, label, description, create });
}

/** @returns {ProviderInfo[]} Providers in registration order. */
export function listProviders() {
  return [...providers.values()];
}

/**
 * @param {string} id
 * @returns {ProviderInfo} The provider, or the demo model for an unknown id.
 */
export function getProviderInfo(id) {
  return providers.get(id) ?? providers.get('mock');
}

/**
 * Instantiate the provider selected in the settings.
 * @param {AISettingsValues} settings
 * @param {ProviderDeps} [deps]
 * @returns {BaseProvider}
 */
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
