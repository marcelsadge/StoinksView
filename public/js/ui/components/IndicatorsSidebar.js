import { EventEmitter } from '../../core/EventEmitter.js';
import { h } from '../dom.js';
import { icon } from '../icons.js';
import { INDICATOR_PRESETS } from '../../config.js';
import { loadJSON, saveJSON } from '../../utils/storage.js';

const STORAGE_KEY = 'indicators-sidebar';

/**
 * Left-hand panel listing the chart indicators. Each row switches an indicator on or off for every
 * chart (the choice is the store's `indicators` list). Opened and closed from the navbar.
 *
 * Events: `toggle` `(isOpen: boolean)` when the panel opens or closes.
 */
export class IndicatorsSidebar extends EventEmitter {
  /**
   * Restore the saved open state (closed by default). Call {@link IndicatorsSidebar#mount} to render.
   * @param {object} deps
   * @param {HTMLElement} deps.root Panel element; its children are replaced on mount.
   * @param {import('../../core/Store.js').Store} deps.store Holds `indicators`, the ids that are on.
   */
  constructor({ root, store }) {
    super();
    this.root = root;
    this.store = store;
    this.isOpen = loadJSON(STORAGE_KEY, {})?.open === true;
  }

  /** Build the header and the indicator list, and keep the list in sync with the store. */
  mount() {
    this.list = h('ul', { class: 'ind-list', role: 'list' });
    this.root.replaceChildren(
      h(
        'header',
        { class: 'ind-header' },
        h('div', { class: 'ind-header__title' }, h('span', { class: 'ind-header__logo', html: icon('chart', 16) }), h('span', {}, 'Indicators')),
        h('button', { class: 'ai-icon-btn', type: 'button', title: 'Close panel', 'aria-label': 'Close panel', html: icon('close', 16), onclick: () => this.close() }),
      ),
      h('div', { class: 'ind-body' }, this.list, h('p', { class: 'ind-note' }, 'Indicators are drawn on every chart, including the home page.')),
    );
    this.store.watch('indicators', () => this.#renderList());
    this.#renderList();
    this.#applyLayout();
  }

  /** Show the panel. */
  open() {
    this.isOpen = true;
    this.#applyLayout();
    this.emit('toggle', true);
  }

  /** Hide the panel. */
  close() {
    this.isOpen = false;
    this.#applyLayout();
    this.emit('toggle', false);
  }

  /** Open if closed, close if open. */
  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  /**
   * Switch an indicator on or off.
   * @param {string} id Indicator preset id.
   */
  #toggleIndicator(id) {
    this.store.update('indicators', (ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]));
  }

  /** One row per indicator: checkbox, name, description and its line colors. */
  #renderList() {
    const active = this.store.get('indicators');
    this.list.replaceChildren(
      ...INDICATOR_PRESETS.map((preset) => {
        const on = active.includes(preset.id);
        return h(
          'li',
          {},
          h(
            'button',
            {
              class: `ind-item${on ? ' is-active' : ''}`,
              type: 'button',
              role: 'switch',
              'aria-checked': String(on),
              onclick: () => this.#toggleIndicator(preset.id),
            },
            h('span', { class: 'ind-item__check', html: on ? icon('check', 14) : '' }),
            h(
              'span',
              { class: 'ind-item__text' },
              h('span', { class: 'ind-item__name' }, preset.name),
              h('span', { class: 'ind-item__desc' }, preset.description),
              h(
                'span',
                { class: 'ind-item__lines' },
                preset.lines.map(({ label, color }) => {
                  const swatch = h('i', { class: 'ind-item__swatch' });
                  swatch.style.background = color;
                  return h('span', { class: 'ind-item__line' }, swatch, label);
                }),
              ),
            ),
          ),
        );
      }),
    );
  }

  /** Reflect `isOpen` in the DOM and save it. */
  #applyLayout() {
    this.root.dataset.open = String(this.isOpen);
    saveJSON(STORAGE_KEY, { open: this.isOpen });
  }
}
