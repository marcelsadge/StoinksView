import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';

/**
 * Prompt box at the bottom of the panel: auto-growing textarea, a context chip showing which chart
 * the model sees (click to toggle), the approval-mode chip, and a send/stop button.
 */
export class Composer {
  /**
   * @param {object} deps
   * @param {import('../ChatSession.js').ChatSession} deps.session For busy state and stopping.
   * @param {import('../aiSettings.js').AISettings} deps.settings The chips toggle `includeContext` and `approvalMode`.
   * @param {import('../../core/Store.js').Store} deps.store Route and timeframe shown on the context chip.
   * @param {(text: string) => void} deps.onSubmit Called with the trimmed message.
   */
  constructor({ session, settings, store, onSubmit }) {
    this.session = session;
    this.settings = settings;
    this.store = store;
    this.onSubmit = onSubmit;

    this.textarea = h('textarea', {
      class: 'ai-input__textarea',
      rows: '1',
      'aria-label': 'Message the chart assistant',
      onkeydown: (event) => this.#onKeyDown(event),
      oninput: () => this.#autosize(),
    });
    this.contextChip = h('button', {
      class: 'ai-chip',
      type: 'button',
      onclick: () => settings.update({ includeContext: !settings.get().includeContext }),
    });
    this.modeChip = h('button', {
      class: 'ai-chip',
      type: 'button',
      onclick: () => settings.update({ approvalMode: settings.get().approvalMode === 'ask' ? 'auto' : 'ask' }),
    });
    this.sendButton = h('button', {
      class: 'ai-send',
      type: 'button',
      onclick: () => (session.busy ? session.stop() : this.submit()),
    });
    this.hint = h('div', { class: 'ai-composer__hint' });
    this.el = h(
      'div',
      { class: 'ai-composer' },
      h(
        'div',
        { class: 'ai-input', onclick: (event) => event.target === event.currentTarget && this.focus() },
        this.textarea,
        h('div', { class: 'ai-input__bar' }, this.contextChip, this.modeChip, h('span', { class: 'ai-input__spacer' }), this.sendButton),
      ),
      this.hint,
    );

    store.on('change', (_state, changed) => {
      if (changed.includes('route') || changed.includes('timeframe')) this.#renderChips();
    });
    settings.on('change', () => {
      this.#renderChips();
      this.#renderHint();
    });
    session.on('busy', () => this.#renderSend());
    this.#renderChips();
    this.#renderHint();
    this.#renderSend();
  }

  /**
   * Send the textarea contents, or `text` (e.g. a suggestion chip) without touching the draft.
   * Does nothing for blank text or while the session is busy.
   * @param {string} [text]
   */
  submit(text) {
    const fromDraft = text === undefined;
    const value = String(fromDraft ? this.textarea.value : text).trim();
    if (!value || this.session.busy) return;
    if (fromDraft) {
      this.textarea.value = '';
      this.#autosize();
    }
    this.onSubmit(value);
  }

  /** Focus the prompt box. */
  focus() {
    this.textarea.focus();
  }

  /**
   * Enter sends, Shift+Enter adds a line, Esc stops a running turn.
   * @param {KeyboardEvent} event
   */
  #onKeyDown(event) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      this.submit();
    } else if (event.key === 'Escape' && this.session.busy) {
      event.preventDefault();
      this.session.stop();
    }
  }

  /** Grow the textarea with its content, up to 200px. */
  #autosize() {
    this.textarea.style.height = 'auto';
    this.textarea.style.height = `${Math.min(this.textarea.scrollHeight, 200)}px`;
  }

  /** Update the placeholder, the context chip (which chart the model sees) and the approval-mode chip. */
  #renderChips() {
    const s = this.settings.get();
    const route = this.store.get('route');
    const onStock = route?.name === 'stock';
    const target = onStock ? `${route.symbol} · ${this.store.get('timeframe')}` : 'Portfolio';
    this.textarea.placeholder = onStock ? `Ask to change the ${route.symbol} chart…` : 'Ask about a stock, e.g. "open TSLA with a 50-day SMA"…';

    this.contextChip.replaceChildren(
      h('span', { class: 'ai-chip__icon', html: icon(s.includeContext ? 'chart' : 'eyeOff', 13) }),
      h('span', {}, target),
    );
    this.contextChip.classList.toggle('is-off', !s.includeContext);
    this.contextChip.title = s.includeContext
      ? 'The assistant sees this chart. Click to stop sharing it.'
      : 'Chart context is off. Click to share the current chart with the assistant.';

    const ask = s.approvalMode === 'ask';
    this.modeChip.replaceChildren(
      h('span', { class: 'ai-chip__icon', html: icon(ask ? 'shield' : 'zap', 13) }),
      h('span', {}, ask ? 'Ask before changes' : 'Auto-apply changes'),
    );
    this.modeChip.title = ask
      ? 'You approve each chart change. Click to apply changes automatically.'
      : 'Chart changes apply immediately. Click to approve each one instead.';
  }

  /** Keyboard hint under the prompt box. */
  #renderHint() {
    const s = this.settings.get();
    this.hint.textContent =
      s.providerId === 'mock'
        ? 'Demo model · connect a local LLM in settings · Shift+Enter for a new line'
        : 'Enter to send · Shift+Enter for a new line';
  }

  /** Send button while idle, stop button while busy. */
  #renderSend() {
    const busy = this.session.busy;
    this.sendButton.innerHTML = icon(busy ? 'stop' : 'arrowUp', 16);
    this.sendButton.classList.toggle('is-busy', busy);
    this.sendButton.setAttribute('aria-label', busy ? 'Stop' : 'Send');
    this.sendButton.title = busy ? 'Stop (Esc)' : 'Send (Enter)';
  }
}
