import { h } from '../../ui/dom.js';
import { icon } from '../../ui/icons.js';
import { renderMarkdown } from '../../utils/markdown.js';

const SPINNER_FRAMES = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢'];
const BUSY_WORDS = ['Thinking', 'Charting', 'Crunching numbers', 'Reading the tape', 'Stoinking'];
const SUGGESTIONS = [
  'Add a 20-period SMA and Bollinger Bands',
  'Draw support and resistance',
  'Mark the high and low',
  'Project the trend forward',
  'Switch to candlesticks with volume',
  'Golden cross on TSLA',
];

/**
 * The conversation thread: user messages, streamed Markdown replies, collapsible "thinking", and
 * Claude Code-style tool rows (● name summary / ⎿ result) with Apply/Reject when approval is needed.
 * Purely a view over ChatSession events.
 */
export class MessageList {
  #assistants = new Map();
  #tools = new Map();
  #autoScroll = true;
  #spinner = 0;
  #empty = true;

  constructor({ session, onSuggestion, onOpenSettings }) {
    this.session = session;
    this.onSuggestion = onSuggestion;
    this.onOpenSettings = onOpenSettings;

    this.thread = h('div', { class: 'ai-thread' });
    this.glyph = h('span', { class: 'ai-busy__glyph' }, SPINNER_FRAMES[0]);
    this.busyText = h('span', { class: 'ai-busy__text' }, 'Thinking…');
    this.busy = h('div', { class: 'ai-busy', hidden: true }, this.glyph, this.busyText, h('span', { class: 'ai-busy__hint' }, 'esc to stop'));
    this.el = h('div', { class: 'ai-messages', role: 'log', 'aria-live': 'polite', onscroll: () => this.#onScroll() }, this.thread, this.busy);
    this.#renderEmpty();

    session.on('reset', () => this.clear());
    session.on('user', ({ text }) => this.#addUser(text));
    session.on('assistant:start', ({ id }) => this.#startAssistant(id));
    session.on('assistant:delta', (event) => this.#updateAssistant(event));
    session.on('assistant:end', (event) => this.#endAssistant(event));
    session.on('tool:start', (event) => this.#startTool(event));
    session.on('tool:approved', ({ id }) => this.#toolApproved(id));
    session.on('tool:end', (event) => this.#endTool(event));
    session.on('notice', ({ text }) => this.#append(h('div', { class: 'ai-notice' }, text)));
    session.on('error', ({ message }) => this.#addError(message));
    session.on('busy', (busy) => this.#setBusy(busy));
  }

  clear() {
    for (const entry of this.#assistants.values()) cancelAnimationFrame(entry.frame);
    this.#assistants.clear();
    this.#tools.clear();
    this.#autoScroll = true;
    this.#renderEmpty();
  }

  #renderEmpty() {
    this.#empty = true;
    this.thread.replaceChildren(
      h(
        'div',
        { class: 'ai-empty' },
        h('div', { class: 'ai-empty__icon', html: icon('sparkle', 26) }),
        h('div', { class: 'ai-empty__title' }, 'Ask the assistant to change the chart'),
        h(
          'p',
          { class: 'ai-empty__text' },
          'It can add indicators, draw levels and annotations, switch timeframes and plot projections on the stock you have open.',
        ),
        h(
          'div',
          { class: 'ai-suggestions' },
          SUGGESTIONS.map((text) => h('button', { class: 'ai-suggestion', type: 'button', onclick: () => this.onSuggestion(text) }, text)),
        ),
      ),
    );
  }

  #append(node) {
    if (this.#empty) {
      this.thread.replaceChildren();
      this.#empty = false;
    }
    this.thread.append(node);
    this.#scroll();
  }

  #addUser(text) {
    this.#autoScroll = true;
    this.#append(h('div', { class: 'ai-msg ai-msg--user' }, text));
  }

  #startAssistant(id) {
    const thinkingBody = h('div', { class: 'ai-thinking__body' });
    const thinkingSummary = h('summary', {}, 'Thinking…');
    const thinking = h('details', { class: 'ai-thinking', hidden: true }, thinkingSummary, thinkingBody);
    const body = h('div', { class: 'ai-md', hidden: true });
    const el = h('div', { class: 'ai-msg ai-msg--assistant' }, thinking, body);
    this.#assistants.set(id, { el, body, thinking, thinkingBody, thinkingSummary, pending: null, frame: 0 });
    this.#append(el);
  }

  #updateAssistant({ id, text, reasoning }) {
    const entry = this.#assistants.get(id);
    if (!entry) return;
    entry.pending = { text, reasoning };
    if (!entry.frame) {
      entry.frame = requestAnimationFrame(() => {
        entry.frame = 0;
        this.#paintAssistant(entry);
      });
    }
  }

  #paintAssistant(entry) {
    const { text = '', reasoning = '' } = entry.pending ?? {};
    if (reasoning) {
      entry.thinking.hidden = false;
      entry.thinkingBody.textContent = reasoning;
    }
    const hasText = Boolean(text.trim());
    entry.body.hidden = !hasText;
    if (hasText) entry.body.innerHTML = renderMarkdown(text);
    this.#scroll();
  }

  #endAssistant({ id, text, reasoning }) {
    const entry = this.#assistants.get(id);
    if (!entry) return;
    cancelAnimationFrame(entry.frame);
    entry.frame = 0;
    entry.pending = { text, reasoning };
    this.#paintAssistant(entry);
    entry.thinkingSummary.textContent = 'Thought process';
    if (!text?.trim() && !reasoning) entry.el.remove(); // tool-only step: the tool rows say it all
    this.#assistants.delete(id);
  }

  #startTool({ id, name, args, summary, needsApproval }) {
    const result = h('div', { class: 'ai-tool__result' }, needsApproval ? 'Waiting for your approval' : 'Running…');
    const details = h('pre', { class: 'ai-tool__details', hidden: true }, JSON.stringify(args, null, 2));
    const el = h('div', { class: 'ai-tool', dataset: { status: needsApproval ? 'pending' : 'running' } });
    const head = h(
      'button',
      {
        class: 'ai-tool__head',
        type: 'button',
        'aria-expanded': 'false',
        title: 'Show arguments and result',
        onclick: () => {
          details.hidden = !details.hidden;
          head.setAttribute('aria-expanded', String(!details.hidden));
          el.classList.toggle('is-open', !details.hidden);
        },
      },
      h('span', { class: 'ai-tool__dot' }),
      h('span', { class: 'ai-tool__name' }, name),
      summary ? h('span', { class: 'ai-tool__summary' }, summary) : null,
      h('span', { class: 'ai-tool__chevron', html: icon('chevronRight', 12) }),
    );
    const approval = needsApproval
      ? h(
          'div',
          { class: 'ai-tool__approval' },
          h('span', { class: 'ai-tool__question' }, 'Apply this change to the chart?'),
          h('button', { class: 'ai-btn ai-btn--primary', type: 'button', onclick: () => this.session.respondToApproval(id, true) }, 'Apply'),
          h('button', { class: 'ai-btn', type: 'button', onclick: () => this.session.respondToApproval(id, false) }, 'Reject'),
        )
      : null;
    el.append(head, result, ...(approval ? [approval] : []), details);
    this.#tools.set(id, { el, result, details, approval, args });
    this.#append(el);
  }

  #toolApproved(id) {
    const tool = this.#tools.get(id);
    if (!tool) return;
    tool.el.dataset.status = 'running';
    tool.result.textContent = 'Running…';
    tool.approval?.remove();
  }

  #endTool({ id, ok, result, error }) {
    const tool = this.#tools.get(id);
    if (!tool) return;
    tool.el.dataset.status = ok ? 'done' : 'error';
    tool.approval?.remove();
    tool.result.textContent = ok ? resultSummary(result) : error;
    tool.details.textContent = `${JSON.stringify(tool.args, null, 2)}\n\n→ ${JSON.stringify(ok ? result : { error }, null, 2)}`;
    this.#tools.delete(id);
    this.#scroll();
  }

  #addError(message) {
    this.#append(
      h(
        'div',
        { class: 'ai-error' },
        h('div', { class: 'ai-error__title' }, 'Something went wrong'),
        h('div', { class: 'ai-error__text' }, message),
        h('button', { class: 'ai-link', type: 'button', onclick: () => this.onOpenSettings() }, 'Open assistant settings'),
      ),
    );
  }

  #setBusy(busy) {
    this.busy.hidden = !busy;
    window.clearInterval(this.#spinner);
    if (!busy) return;
    this.busyText.textContent = `${BUSY_WORDS[Math.floor(Math.random() * BUSY_WORDS.length)]}…`;
    let frame = 0;
    this.#spinner = window.setInterval(() => {
      frame = (frame + 1) % SPINNER_FRAMES.length;
      this.glyph.textContent = SPINNER_FRAMES[frame];
    }, 110);
    this.#scroll();
  }

  #onScroll() {
    const el = this.el;
    this.#autoScroll = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  }

  #scroll() {
    if (this.#autoScroll) this.el.scrollTop = this.el.scrollHeight;
  }
}

function resultSummary(result) {
  if (result?.message) return result.message;
  if (Array.isArray(result?.rows)) return `Read ${result.returned} of ${result.total_bars} bars (${result.timeframe}, ${result.bars})`;
  if (result && 'timeframe' in result) return result.symbol ? `Read ${result.symbol} ${result.timeframe} chart state` : 'Read chart state';
  return 'Done';
}
