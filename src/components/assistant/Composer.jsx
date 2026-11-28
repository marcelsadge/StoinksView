import { useImperativeHandle, useRef } from 'react';
import { Icon } from '../Icon.jsx';
import { useServices } from '../../app/context.js';
import { useEmitterValue, useStoreValue } from '../../app/hooks.js';

/**
 * Prompt box at the bottom of the panel: auto-growing textarea, a context chip showing which chart
 * the model sees (click to toggle), the approval-mode chip, and a send/stop button.
 *
 * `ref` gets `focus()` and `submit(text?)`: send the draft, or `text` (e.g. a suggestion chip)
 * without touching the draft. Blank text, or a busy session, sends nothing.
 * @param {{ onSubmit: (text: string) => void, ref?: import('react').Ref<{ focus: () => void, submit: (text?: string) => void }> }} props
 */
export function Composer({ onSubmit, ref }) {
  const { session, aiSettings } = useServices();
  const settings = useEmitterValue(aiSettings, 'change', () => aiSettings.get());
  const busy = useEmitterValue(session, 'busy', () => session.busy);
  const route = useStoreValue('route');
  const timeframe = useStoreValue('timeframe');
  const textareaRef = useRef(null);

  /** Grow the textarea with its content, up to 200px. */
  const autosize = () => {
    const el = textareaRef.current;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  };

  /** @param {string} [text] */
  const submit = (text) => {
    const fromDraft = text === undefined;
    const value = String(fromDraft ? textareaRef.current.value : text).trim();
    if (!value || session.busy) return;
    if (fromDraft) {
      textareaRef.current.value = '';
      autosize();
    }
    onSubmit(value);
  };
  const focus = () => textareaRef.current?.focus();
  useImperativeHandle(ref, () => ({ focus, submit }));

  /** Enter sends, Shift+Enter adds a line, Esc stops a running turn. */
  const onKeyDown = (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    } else if (event.key === 'Escape' && session.busy) {
      event.preventDefault();
      session.stop();
    }
  };

  const onStock = route?.name === 'stock';
  const target = onStock ? `${route.symbol} · ${timeframe}` : 'Home';
  const ask = settings.approvalMode === 'ask';

  return (
    <div className="ai-composer">
      <div className="ai-input" onClick={(event) => event.target === event.currentTarget && focus()}>
        <textarea
          className="ai-input__textarea"
          rows={1}
          aria-label="Message the chart assistant"
          placeholder={onStock ? `Ask to change the ${route.symbol} chart…` : 'Ask about a stock, e.g. "open TSLA with a 50-day SMA"…'}
          ref={textareaRef}
          onKeyDown={onKeyDown}
          onInput={autosize}
        />
        <div className="ai-input__bar">
          <button
            className={`ai-chip${settings.includeContext ? '' : ' is-off'}`}
            type="button"
            title={
              settings.includeContext
                ? 'The assistant sees this chart. Click to stop sharing it.'
                : 'Chart context is off. Click to share the current chart with the assistant.'
            }
            onClick={() => aiSettings.update({ includeContext: !aiSettings.get().includeContext })}
          >
            <span className="ai-chip__icon">
              <Icon name={settings.includeContext ? 'chart' : 'eyeOff'} size={13} />
            </span>
            <span>{target}</span>
          </button>
          <button
            className="ai-chip"
            type="button"
            title={ask ? 'You approve each chart change. Click to apply changes automatically.' : 'Chart changes apply immediately. Click to approve each one instead.'}
            onClick={() => aiSettings.update({ approvalMode: aiSettings.get().approvalMode === 'ask' ? 'auto' : 'ask' })}
          >
            <span className="ai-chip__icon">
              <Icon name={ask ? 'shield' : 'zap'} size={13} />
            </span>
            <span>{ask ? 'Ask before changes' : 'Auto-apply changes'}</span>
          </button>
          <span className="ai-input__spacer" />
          <button
            className={`ai-send${busy ? ' is-busy' : ''}`}
            type="button"
            aria-label={busy ? 'Stop' : 'Send'}
            title={busy ? 'Stop (Esc)' : 'Send (Enter)'}
            onClick={() => (session.busy ? session.stop() : submit())}
          >
            <Icon name={busy ? 'stop' : 'arrowUp'} size={16} />
          </button>
        </div>
      </div>
      <div className="ai-composer__hint">
        {settings.providerId === 'mock' ? 'Demo model · connect a local LLM in settings · Shift+Enter for a new line' : 'Enter to send · Shift+Enter for a new line'}
      </div>
    </div>
  );
}
