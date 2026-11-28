import { h } from '../dom.js';
import { TIMEFRAMES } from '../../config.js';

/**
 * Row of range buttons under the chart (1D 1W 1M 3M YTD 1Y 5Y MAX), with an optional trailing slot.
 * onPreview fires on hover/focus so the page can start loading that range before the click.
 */
export class TimeframeBar {
  constructor({ active, onChange, onPreview, trailing = null }) {
    this.buttons = new Map();
    const group = h(
      'div',
      { class: 'timeframe-bar__group', role: 'tablist', 'aria-label': 'Chart range' },
      TIMEFRAMES.map((tf) => {
        const button = h(
          'button',
          {
            class: 'timeframe-bar__btn',
            type: 'button',
            role: 'tab',
            onclick: () => onChange(tf.id),
            onpointerenter: () => onPreview?.(tf.id),
            onfocus: () => onPreview?.(tf.id),
          },
          tf.label,
        );
        this.buttons.set(tf.id, button);
        return button;
      }),
    );
    this.el = h('div', { class: 'timeframe-bar' }, group, trailing && h('div', { class: 'timeframe-bar__trailing' }, trailing));
    this.setActive(active);
  }

  setActive(id) {
    for (const [key, button] of this.buttons) {
      const active = key === id;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    }
  }
}
