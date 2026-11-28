import { h } from '../dom.js';
import { icon } from '../icons.js';
import { overlayTitle } from '../../chart/overlays.js';

/**
 * Chips above the chart listing every overlay (from the user or the AI), with live values for
 * line indicators and a remove button on each.
 */
export class OverlayLegend {
  constructor({ onRemove, onClear, formatPrice }) {
    this.onRemove = onRemove;
    this.onClear = onClear;
    this.formatPrice = formatPrice;
    this.valueEls = new Map();
    this.el = h('div', { class: 'overlay-legend', hidden: true });
  }

  setOverlays(specs) {
    this.valueEls.clear();
    const chips = specs.map((spec) => {
      const value = h('span', { class: 'overlay-chip__value' });
      this.valueEls.set(spec.id, value);
      const swatch = h('i', { class: 'overlay-chip__swatch' });
      swatch.style.background = spec.color;
      return h(
        'span',
        { class: 'overlay-chip', title: `${spec.id} · ${spec.type}` },
        swatch,
        h('span', { class: 'overlay-chip__label' }, overlayTitle(spec)),
        value,
        h('button', {
          class: 'overlay-chip__remove',
          type: 'button',
          'aria-label': `Remove ${overlayTitle(spec)}`,
          html: icon('close', 12),
          onclick: () => this.onRemove(spec.id),
        }),
      );
    });
    if (specs.length > 1) {
      chips.push(h('button', { class: 'overlay-legend__clear', type: 'button', onclick: () => this.onClear() }, 'Clear all'));
    }
    this.el.replaceChildren(...chips);
    this.el.hidden = specs.length === 0;
  }

  /** values: Map(id → number|null), from StockChart.overlayValuesAt(). */
  setValues(values) {
    for (const [id, el] of this.valueEls) {
      const value = values.get(id);
      el.textContent = Number.isFinite(value) ? this.formatPrice(value) : '';
    }
  }
}
