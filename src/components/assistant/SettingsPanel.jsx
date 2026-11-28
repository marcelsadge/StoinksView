import { useEffect, useState } from 'react';
import { Icon } from '../Icon.jsx';
import { DEFAULT_AI_SETTINGS, LLM_PRESETS } from '../../ai/aiSettings.js';
import { createProvider, getProviderInfo, listProviders } from '../../ai/providers/providerRegistry.js';
import { useServices } from '../../app/context.js';
import { useEmitterValue } from '../../app/hooks.js';

/**
 * Settings view that slides over the thread: which provider/model to use, how to reach it, and how
 * the assistant behaves. Changes save immediately (localStorage).
 * @param {{ open: boolean, onClose: () => void }} props
 */
export function SettingsPanel({ open, onClose }) {
  const { aiSettings, serverCaps: caps } = useServices();
  const s = useEmitterValue(aiSettings, 'change', () => aiSettings.get());
  const update = (patch) => aiSettings.update(patch);
  const isLocal = s.providerId === 'openai-compatible';
  const [models, setModels] = useState(/** @type {string[]} */ ([]));
  const [test, setTest] = useState({ text: '', tone: '' });
  /** Bumped by "Reset to defaults" so text fields drop their drafts. */
  const [resetCount, setResetCount] = useState(0);

  /** "Test connection": list the server's models (8 s timeout), fill the model suggestions, and report the result. */
  const testConnection = async () => {
    setTest({ text: 'Testing…', tone: '' });
    try {
      const settings = aiSettings.get();
      const provider = createProvider(settings, { serverCaps: caps });
      const signal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(8000) : undefined;
      const list = await provider.listModels(signal);
      setModels(list);
      let text = list.length
        ? `Connected · ${list.length} model${list.length === 1 ? '' : 's'}: ${list.slice(0, 3).join(', ')}${list.length > 3 ? '…' : ''}`
        : 'Connected (the server did not list any models)';
      if (list.length && settings.model && !list.includes(settings.model)) text += `. Note: "${settings.model}" isn't in that list.`;
      setTest({ text, tone: 'is-ok' });
    } catch (error) {
      setTest({ text: error.name === 'TimeoutError' ? 'Timed out waiting for the model server.' : error.message, tone: 'is-error' });
    }
  };

  return (
    <div className="ai-settings" role="dialog" aria-label="Assistant settings" hidden={!open}>
      {open ? (
        <>
          <div className="ai-settings__header">
            <span>Assistant settings</span>
            <button className="ai-icon-btn" type="button" aria-label="Close settings" onClick={onClose}>
              <Icon name="close" size={14} />
            </button>
          </div>
          <div className="ai-settings__body" key={resetCount}>
            <Group title="Model">
              <Field label="Provider" hint={getProviderInfo(s.providerId).description}>
                <Select options={listProviders().map((p) => [p.id, p.label])} value={s.providerId} onChange={(value) => update({ providerId: value })} />
              </Field>
              {isLocal ? (
                <div className="ai-settings__local">
                  <Field label="Server preset">
                    <Select
                      options={LLM_PRESETS.map((p) => [p.id, p.label])}
                      value={s.preset}
                      onChange={(value) => {
                        const preset = LLM_PRESETS.find((p) => p.id === value);
                        update({ preset: value, ...(preset?.baseUrl ? { baseUrl: preset.baseUrl } : {}) });
                      }}
                    />
                  </Field>
                  <Field label="Base URL" hint="OpenAI-compatible endpoint, usually ending in /v1.">
                    <CommitInput
                      value={s.baseUrl}
                      placeholder="http://127.0.0.1:11434/v1"
                      spellCheck="false"
                      onCommit={(value) => update({ baseUrl: value.trim(), preset: LLM_PRESETS.find((p) => p.baseUrl === value.trim())?.id ?? 'custom' })}
                    />
                  </Field>
                  <Field label="Model" hint={'The model id on your server (what you pulled or loaded). "Test connection" lists them.'}>
                    <div>
                      <CommitInput value={s.model} placeholder="e.g. kimi-k3" list="ai-model-options" spellCheck="false" onCommit={(value) => update({ model: value.trim() })} />
                      <datalist id="ai-model-options">
                        {models.map((m) => (
                          <option key={m} value={m} />
                        ))}
                      </datalist>
                    </div>
                  </Field>
                  <Field label="API key" hint="Usually not needed for local servers. Stored only in this browser.">
                    <CommitInput type="password" value={s.apiKey} placeholder="Optional" autoComplete="off" onCommit={(value) => update({ apiKey: value.trim() })} />
                  </Field>
                  <Field label="Temperature">
                    <CommitInput
                      type="number"
                      min="0"
                      max="2"
                      step="0.1"
                      value={String(s.temperature)}
                      onCommit={(value) => update({ temperature: clampNumber(value, 0, 2, DEFAULT_AI_SETTINGS.temperature) })}
                    />
                  </Field>
                  <Field label="Tool calling" hint="Switch to prompt-based if your server or model ignores the tools parameter.">
                    <Select
                      options={[
                        ['native', 'Native function calling'],
                        ['prompt', 'Prompt-based (<tool_call> in text)'],
                      ]}
                      value={s.toolMode}
                      onChange={(value) => update({ toolMode: value })}
                    />
                  </Field>
                  <Checkbox
                    label="Route through the StoinksView server (avoids CORS)"
                    checked={s.useProxy && caps.llmProxy}
                    disabled={!caps.llmProxy}
                    onChange={(checked) => update({ useProxy: checked })}
                  />
                  {caps.llmProxy ? null : (
                    <Hint text='Proxy unavailable: run the app with "npm start" to enable it. Without it, the browser calls your model server directly, so the server must allow CORS.' />
                  )}
                  <div className="ai-settings__test">
                    <button className="ai-btn" type="button" onClick={testConnection}>
                      Test connection
                    </button>
                    <span className={`ai-test-status ${test.tone}`.trim()} role="status">
                      {test.text}
                    </span>
                  </div>
                </div>
              ) : (
                <Hint text='Pick "Local model" to connect Kimi or any other model served with an OpenAI-compatible API.' />
              )}
            </Group>
            <Group title="Behavior">
              <Field label="Chart changes">
                <Select
                  options={[
                    ['auto', 'Apply automatically'],
                    ['ask', 'Ask before each change'],
                  ]}
                  value={s.approvalMode}
                  onChange={(value) => update({ approvalMode: value })}
                />
              </Field>
              <Checkbox label="Share the current chart with the model" checked={s.includeContext} disabled={false} onChange={(checked) => update({ includeContext: checked })} />
              <Field label="Max tool steps per message">
                <CommitInput
                  type="number"
                  min="1"
                  max="25"
                  step="1"
                  value={String(s.maxSteps)}
                  onCommit={(value) => update({ maxSteps: Math.round(clampNumber(value, 1, 25, DEFAULT_AI_SETTINGS.maxSteps)) })}
                />
              </Field>
            </Group>
          </div>
          <div className="ai-settings__footer">
            <button
              className="ai-btn"
              type="button"
              onClick={() => {
                if (window.confirm('Reset assistant settings to their defaults?')) {
                  aiSettings.reset();
                  setResetCount((n) => n + 1);
                }
              }}
            >
              Reset to defaults
            </button>
            <button className="ai-btn ai-btn--primary" type="button" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

// ---- form helpers ------------------------------------------------------------------------------

/** @param {{ title: string, children: import('react').ReactNode }} props */
function Group({ title, children }) {
  return (
    <fieldset className="ai-group">
      <legend className="ai-group__title">{title}</legend>
      {children}
    </fieldset>
  );
}

/** Labeled control with an optional hint under it. */
function Field({ label, hint, children }) {
  return (
    <label className="ai-field">
      <span className="ai-field__label">{label}</span>
      {children}
      {hint ? <Hint text={hint} /> : null}
    </label>
  );
}

/** @param {{ text: string }} props Small explanatory text. */
function Hint({ text }) {
  return <p className="ai-field__hint">{text}</p>;
}

/**
 * @param {{ options: Array<[string, string]>, value: string, onChange: (value: string) => void }} props
 */
function Select({ options, value, onChange }) {
  return (
    <select className="ai-control" value={value} onChange={(event) => onChange(event.target.value)}>
      {options.map(([id, label]) => (
        <option key={id} value={id}>
          {label}
        </option>
      ))}
    </select>
  );
}

/**
 * Text input (or another type via `type`) that reports committed changes: on blur or Enter, not on
 * every keystroke, so half-typed values (an empty number field) aren't saved and clamped.
 * @param {{ value: string, onCommit: (value: string) => void, type?: string, [prop: string]: any }} props
 */
function CommitInput({ value, onCommit, type = 'text', ...rest }) {
  const [draft, setDraft] = useState(value);
  const [commits, setCommits] = useState(0);
  // Show the saved value after every commit, even when saving cleaned it up to what it already was.
  useEffect(() => setDraft(value), [value, commits]);
  const commit = () => {
    if (draft === value) return;
    onCommit(draft);
    setCommits((n) => n + 1);
  };
  return (
    <input
      className="ai-control"
      type={type}
      {...rest}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === 'Enter' && commit()}
    />
  );
}

/**
 * @param {{ label: string, checked: boolean, disabled: boolean, onChange: (checked: boolean) => void }} props
 */
function Checkbox({ label, checked, disabled, onChange }) {
  return (
    <label className={`ai-check${disabled ? ' is-disabled' : ''}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span>{label}</span>
    </label>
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
