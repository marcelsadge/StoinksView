import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { DEFAULT_AI_SETTINGS, LLM_PRESETS } from '../aiSettings.js';
import { createProvider, getProviderInfo, listProviders } from '../providers/providerRegistry.js';

/**
 * Settings view that slides over the thread: which provider/model to use, how to reach it, and how
 * the assistant behaves. Changes save immediately (localStorage).
 */
export class SettingsPanel {
  /**
   * @param {object} deps
   * @param {import('../aiSettings.js').AISettings} deps.settings Edited in place.
   * @param {import('../../services/serverInfo.js').ServerCapabilities} deps.serverCaps Whether the proxy option is available.
   * @param {() => void} deps.onClose Close button or Done was clicked.
   */
  constructor({ settings, serverCaps, onClose }) {
    this.settings = settings;
    this.serverCaps = serverCaps;
    this.onClose = onClose;
    this.el = h('div', { class: 'ai-settings', role: 'dialog', 'aria-label': 'Assistant settings', hidden: true });
  }

  /** @returns {boolean} */
  get isOpen() {
    return !this.el.hidden;
  }

  /** Render from the current settings and show. */
  open() {
    this.#render();
    this.el.hidden = false;
  }

  /** Hide (settings are already saved). */
  close() {
    this.el.hidden = true;
  }

  /** Build the form. Local-model fields only appear when the OpenAI-compatible provider is selected. */
  #render() {
    const s = this.settings.get();
    const caps = this.serverCaps;
    const update = (patch) => this.settings.update(patch);
    const isLocal = s.providerId === 'openai-compatible';

    const providerSelect = select(
      listProviders().map((p) => [p.id, p.label]),
      s.providerId,
      (value) => {
        update({ providerId: value });
        this.#render();
      },
    );
    const presetSelect = select(
      LLM_PRESETS.map((p) => [p.id, p.label]),
      s.preset,
      (value) => {
        const preset = LLM_PRESETS.find((p) => p.id === value);
        update({ preset: value, ...(preset?.baseUrl ? { baseUrl: preset.baseUrl } : {}) });
        this.#render();
      },
    );
    const baseUrl = input({ value: s.baseUrl, placeholder: 'http://127.0.0.1:11434/v1', spellcheck: 'false' }, (value) =>
      update({ baseUrl: value.trim(), preset: LLM_PRESETS.find((p) => p.baseUrl === value.trim())?.id ?? 'custom' }),
    );
    this.modelOptions = h('datalist', { id: 'ai-model-options' });
    const model = input({ value: s.model, placeholder: 'e.g. kimi-k3', list: 'ai-model-options', spellcheck: 'false' }, (value) =>
      update({ model: value.trim() }),
    );
    const apiKey = input({ type: 'password', value: s.apiKey, placeholder: 'Optional', autocomplete: 'off' }, (value) =>
      update({ apiKey: value.trim() }),
    );
    const temperature = input({ type: 'number', min: '0', max: '2', step: '0.1', value: String(s.temperature) }, (value) =>
      update({ temperature: clampNumber(value, 0, 2, DEFAULT_AI_SETTINGS.temperature) }),
    );
    const toolMode = select(
      [
        ['native', 'Native function calling'],
        ['prompt', 'Prompt-based (<tool_call> in text)'],
      ],
      s.toolMode,
      (value) => update({ toolMode: value }),
    );
    const proxy = checkbox(
      'Route through the StoinksView server (avoids CORS)',
      s.useProxy && caps.llmProxy,
      !caps.llmProxy,
      (checked) => update({ useProxy: checked }),
    );
    const testStatus = h('span', { class: 'ai-test-status', role: 'status' });
    const testButton = h('button', { class: 'ai-btn', type: 'button', onclick: () => this.#test(testStatus) }, 'Test connection');

    const approval = select(
      [
        ['auto', 'Apply automatically'],
        ['ask', 'Ask before each change'],
      ],
      s.approvalMode,
      (value) => update({ approvalMode: value }),
    );
    const context = checkbox('Share the current chart with the model', s.includeContext, false, (checked) =>
      update({ includeContext: checked }),
    );
    const maxSteps = input({ type: 'number', min: '1', max: '25', step: '1', value: String(s.maxSteps) }, (value) =>
      update({ maxSteps: Math.round(clampNumber(value, 1, 25, DEFAULT_AI_SETTINGS.maxSteps)) }),
    );

    this.el.replaceChildren(
      h(
        'div',
        { class: 'ai-settings__header' },
        h('span', {}, 'Assistant settings'),
        h('button', { class: 'ai-icon-btn', type: 'button', 'aria-label': 'Close settings', html: icon('close', 14), onclick: () => this.onClose() }),
      ),
      h(
        'div',
        { class: 'ai-settings__body' },
        group(
          'Model',
          field('Provider', providerSelect, hint(getProviderInfo(s.providerId).description)),
          isLocal
            ? h(
                'div',
                { class: 'ai-settings__local' },
                field('Server preset', presetSelect),
                field('Base URL', baseUrl, hint('OpenAI-compatible endpoint, usually ending in /v1.')),
                field('Model', h('div', {}, model, this.modelOptions), hint('The model id on your server (what you pulled or loaded). "Test connection" lists them.')),
                field('API key', apiKey, hint('Usually not needed for local servers. Stored only in this browser.')),
                field('Temperature', temperature),
                field('Tool calling', toolMode, hint('Switch to prompt-based if your server or model ignores the tools parameter.')),
                proxy,
                caps.llmProxy
                  ? null
                  : hint('Proxy unavailable: run the app with "npm start" to enable it. Without it, the browser calls your model server directly, so the server must allow CORS.'),
                h('div', { class: 'ai-settings__test' }, testButton, testStatus),
              )
            : hint('Pick "Local model" to connect Kimi or any other model served with an OpenAI-compatible API.'),
        ),
        group('Behavior', field('Chart changes', approval), context, field('Max tool steps per message', maxSteps)),
      ),
      h(
        'div',
        { class: 'ai-settings__footer' },
        h(
          'button',
          {
            class: 'ai-btn',
            type: 'button',
            onclick: () => {
              if (window.confirm('Reset assistant settings to their defaults?')) {
                this.settings.reset();
                this.#render();
              }
            },
          },
          'Reset to defaults',
        ),
        h('button', { class: 'ai-btn ai-btn--primary', type: 'button', onclick: () => this.onClose() }, 'Done'),
      ),
    );
  }

  /**
   * "Test connection": list the server's models (8 s timeout), fill the model suggestions, and
   * report the result.
   * @param {HTMLElement} statusEl Where the result is shown.
   */
  async #test(statusEl) {
    statusEl.className = 'ai-test-status';
    statusEl.textContent = 'Testing…';
    try {
      const settings = this.settings.get();
      const provider = createProvider(settings, { serverCaps: this.serverCaps });
      const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(8000) : undefined;
      const models = await provider.listModels(signal);
      this.modelOptions.replaceChildren(...models.map((m) => h('option', { value: m })));
      statusEl.classList.add('is-ok');
      let text = models.length
        ? `Connected · ${models.length} model${models.length === 1 ? '' : 's'}: ${models.slice(0, 3).join(', ')}${models.length > 3 ? '…' : ''}`
        : 'Connected (the server did not list any models)';
      if (models.length && settings.model && !models.includes(settings.model)) text += `. Note: "${settings.model}" isn't in that list.`;
      statusEl.textContent = text;
    } catch (error) {
      statusEl.classList.add('is-error');
      statusEl.textContent = error.name === 'TimeoutError' ? 'Timed out waiting for the model server.' : error.message;
    }
  }
}

// ---- form helpers ------------------------------------------------------------------------------

/**
 * @param {string} title Legend text.
 * @param {...any} children Fields; null entries are skipped.
 * @returns {HTMLFieldSetElement}
 */
function group(title, ...children) {
  return h('fieldset', { class: 'ai-group' }, h('legend', { class: 'ai-group__title' }, title), children);
}

/**
 * Labeled control.
 * @param {string} label
 * @param {Node} control
 * @param {...any} extra Hints shown under the control.
 * @returns {HTMLLabelElement}
 */
function field(label, control, ...extra) {
  return h('label', { class: 'ai-field' }, h('span', { class: 'ai-field__label' }, label), control, extra);
}

/**
 * @param {string} text
 * @returns {HTMLParagraphElement} Small explanatory text.
 */
function hint(text) {
  return h('p', { class: 'ai-field__hint' }, text);
}

/**
 * @param {Array<[string, string]>} options [value, label] pairs.
 * @param {string} value Selected value.
 * @param {(value: string) => void} onChange
 * @returns {HTMLSelectElement}
 */
function select(options, value, onChange) {
  const el = h(
    'select',
    { class: 'ai-control', onchange: (event) => onChange(event.target.value) },
    options.map(([id, label]) => h('option', { value: id }, label)),
  );
  el.value = value;
  return el;
}

/**
 * Text input (or another type via `props.type`) that reports committed changes.
 * @param {Record<string, any>} props Attributes, e.g. `value`, `placeholder`, `type`.
 * @param {(value: string) => void} onChange Called on `change` (blur or Enter), not every keystroke.
 * @returns {HTMLInputElement}
 */
function input(props, onChange) {
  return h('input', { class: 'ai-control', type: 'text', ...props, onchange: (event) => onChange(event.target.value) });
}

/**
 * @param {string} label
 * @param {boolean} checked
 * @param {boolean} disabled
 * @param {(checked: boolean) => void} onChange
 * @returns {HTMLLabelElement}
 */
function checkbox(label, checked, disabled, onChange) {
  return h(
    'label',
    { class: `ai-check${disabled ? ' is-disabled' : ''}` },
    h('input', { type: 'checkbox', checked, disabled, onchange: (event) => onChange(event.target.checked) }),
    h('span', {}, label),
  );
}

/**
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback Used when `value` isn't a number.
 * @returns {number}
 */
function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}
