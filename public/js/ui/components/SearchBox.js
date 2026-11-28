import { h } from '../dom.js';
import { icon } from '../icons.js';
import { searchTickers } from '../../data/tickers.js';

/**
 * Navbar ticker search with keyboard navigation. Any ticker-shaped query can be opened directly.
 * The highlighted result is preloaded (onPreview) so opening it is instant.
 */
export class SearchBox {
  #results = [];
  #active = -1;
  #previewTimer = 0;

  constructor({ onSelect, onPreview }) {
    this.onSelect = onSelect;
    this.onPreview = onPreview;
    this.input = h('input', {
      class: 'search__input',
      type: 'search',
      placeholder: 'Search',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'Search stocks',
      oninput: () => this.#update(),
      onfocus: () => this.#update(),
      onkeydown: (event) => this.#onKeyDown(event),
    });
    this.list = h('ul', { class: 'search__results', role: 'listbox', hidden: true });
    this.el = h('div', { class: 'search' }, h('span', { class: 'search__icon', html: icon('search') }), this.input, this.list);
    document.addEventListener('pointerdown', this.#onOutside);
  }

  destroy() {
    document.removeEventListener('pointerdown', this.#onOutside);
  }

  #onOutside = (event) => {
    if (!this.el.contains(event.target)) this.#close();
  };

  #update() {
    const query = this.input.value.trim();
    this.#results = query ? searchTickers(query) : [];
    const typed = query.toUpperCase();
    if (/^[A-Za-z.\-]{1,6}$/.test(query) && !this.#results.some((r) => r.symbol === typed)) {
      this.#results.push({ symbol: typed, name: 'Open this ticker' });
    }
    this.#active = this.#results.length ? 0 : -1;
    this.#render();
  }

  #render() {
    this.list.replaceChildren(
      ...this.#results.map((result, index) =>
        h(
          'li',
          {
            class: `search__result${index === this.#active ? ' is-active' : ''}`,
            role: 'option',
            'aria-selected': String(index === this.#active),
            onpointerdown: (event) => {
              event.preventDefault();
              this.#choose(index);
            },
            onpointerenter: () => this.#schedulePreview(result.symbol),
          },
          h('span', { class: 'search__symbol' }, result.symbol),
          h('span', { class: 'search__name' }, result.name),
        ),
      ),
    );
    this.list.hidden = this.#results.length === 0;
    this.#schedulePreview(this.#results[this.#active]?.symbol);
  }

  /** Debounced so typing doesn't fire a request per keystroke. */
  #schedulePreview(symbol) {
    window.clearTimeout(this.#previewTimer);
    if (!symbol || !this.onPreview) return;
    this.#previewTimer = window.setTimeout(() => this.onPreview(symbol), 250);
  }

  #onKeyDown(event) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!this.#results.length) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      this.#active = (this.#active + delta + this.#results.length) % this.#results.length;
      this.#render();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.#choose(Math.max(this.#active, 0));
    } else if (event.key === 'Escape') {
      this.#close();
      this.input.blur();
    }
  }

  #choose(index) {
    const result = this.#results[index];
    if (!result) return;
    this.input.value = '';
    this.#close();
    this.input.blur();
    this.onSelect(result.symbol);
  }

  #close() {
    window.clearTimeout(this.#previewTimer);
    this.#results = [];
    this.#active = -1;
    this.list.hidden = true;
  }
}
