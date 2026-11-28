import { h } from '../dom.js';

/**
 * Loading / error states around a chart. The chart is only shown once real data has arrived:
 *   loading    → skeleton, chart hidden (first load)
 *   refreshing → previous chart stays, dimmed, with a progress bar (e.g. switching timeframe)
 *   ready      → chart visible
 *   error      → chart hidden, message + Retry
 * Apply it to a `.chart-frame` element; CSS keys off its data-state attribute.
 */
export class ChartStatus {
  constructor(frame, { onRetry }) {
    this.frame = frame;
    this.message = h('p', { class: 'chart-error__text' });
    this.retry = h('button', { class: 'btn btn--outline btn--sm', type: 'button', onclick: () => onRetry() }, 'Retry');
    frame.append(
      h('div', { class: 'chart-skeleton', 'aria-hidden': 'true' }),
      h('div', { class: 'chart-progress', 'aria-hidden': 'true' }),
      h('div', { class: 'chart-error', role: 'alert' }, this.message, this.retry),
    );
    this.set('loading');
  }

  get state() {
    return this.frame.dataset.state;
  }

  set(state, { message = '', retryable = true } = {}) {
    this.frame.dataset.state = state;
    this.frame.setAttribute('aria-busy', String(state === 'loading' || state === 'refreshing'));
    if (state === 'error') {
      this.message.textContent = message;
      this.retry.hidden = !retryable;
    }
  }
}
