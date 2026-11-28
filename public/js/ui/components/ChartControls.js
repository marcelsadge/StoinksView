import { h } from '../dom.js';

const TYPES = [
  { id: 'line', label: 'Line' },
  { id: 'area', label: 'Area' },
  { id: 'candlestick', label: 'Candles' },
];
const TOGGLES = [
  { key: 'showVolume', label: 'Volume' },
  { key: 'showGrid', label: 'Axes' },
];

/** @typedef {import('../../config.js').ChartType} ChartType */
/** @typedef {import('../../config.js').ChartOptions} ChartOptions */

/** Chart type segmented control plus volume/axes toggles. */
export class ChartControls {
  /**
   * @param {object} options
   * @param {ChartType} options.type Selected chart type.
   * @param {ChartOptions} options.options Current display options.
   * @param {(type: ChartType) => void} options.onTypeChange
   * @param {(patch: Partial<ChartOptions>) => void} options.onOptionsChange Called with the one toggled option.
   * @param {Array<keyof ChartOptions>} [options.toggles] Which toggles to show (default: all).
   */
  constructor({ type, options, onTypeChange, onOptionsChange, toggles: shown }) {
    this.typeButtons = new Map();
    this.toggleButtons = new Map();
    const types = h(
      'div',
      { class: 'segmented', role: 'group', 'aria-label': 'Chart type' },
      TYPES.map(({ id, label }) => {
        const button = h('button', { class: 'segmented__btn', type: 'button', onclick: () => onTypeChange(id) }, label);
        this.typeButtons.set(id, button);
        return button;
      }),
    );
    const toggles = TOGGLES.filter(({ key }) => !shown || shown.includes(key)).map(({ key, label }) => {
      const button = h(
        'button',
        { class: 'chip-toggle', type: 'button', onclick: () => onOptionsChange({ [key]: !this.options[key] }) },
        label,
      );
      this.toggleButtons.set(key, button);
      return button;
    });
    this.el = h('div', { class: 'chart-controls' }, toggles, types);
    this.update({ type, options });
  }

  /**
   * Reflect the current type and options (omitted ones are kept).
   * @param {{ type?: ChartType, options?: ChartOptions }} state
   */
  update({ type = this.type, options = this.options }) {
    this.type = type;
    this.options = options;
    for (const [id, button] of this.typeButtons) button.classList.toggle('is-active', id === type);
    for (const [key, button] of this.toggleButtons) {
      button.classList.toggle('is-active', Boolean(options[key]));
      button.setAttribute('aria-pressed', String(Boolean(options[key])));
    }
  }
}
