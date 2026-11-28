import { h } from '../dom.js';
import { searchTickers } from '../../data/tickers.js';
import { loadJSON, saveJSON } from '../../utils/storage.js';
import { formatPercent, formatPrice, formatSignedPrice } from '../../utils/format.js';
import { fetchOptionChain } from '../../services/marketData/OptionChains.js';
import { OptionChainPanel, formatExpiration } from '../components/OptionChainPanel.js';
import {
  CONTRACT_SIZE,
  RISK_FREE_RATE,
  bsPrice,
  buildProjection,
  defaultRange,
  expiryCloseMs,
  impliedVol,
  summarizePosition,
  yearsBetween,
} from '../../utils/optionMath.js';

/** @typedef {import('../components/OptionChainPanel.js').OptionPick} OptionPick */
/** @typedef {import('../../services/marketData/OptionChains.js').OptionChain} OptionChain */
/** @typedef {import('../../utils/optionMath.js').Position} Position */

/** What the grid cells show. */
const VALUE_MODES = [
  { id: 'pl', label: 'Profit / loss ($)' },
  { id: 'pct', label: 'Return (% of premium)' },
  { id: 'value', label: 'Option value ($)' },
];
const IV_SHIFTS = [-50, -25, -10, 0, 10, 25, 50];
const MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const FULL_DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
/** Line colors for the line view, ordered by date (one hue, darker → lighter as expiry nears). */
const LINE_COLORS = ['#4a78c2', '#6a95db', '#93b6ee', '#d3e3fb'];
/** Heatmap sizing: width taken by the price and +/-% columns, and by each date column (cell + spacing). */
const HEAT_FIXED_PX = 160;
const HEAT_COLUMN_PX = 52;

/**
 * Options calculator (#/options): look up a symbol, pick a contract from its chain, enter
 * contracts and a price range, and see the estimated profit/loss across prices and dates
 * (Black-Scholes, using the volatility implied by the entered option price).
 */
export class OptionsPage {
  /** @type {OptionChain | null} Chain from the last "Get price". */
  #chain = null;
  /** @type {OptionPick | null} */
  #pick = null;
  /** @type {'buy' | 'write'} */
  #side = 'buy';
  #ivShift = 0;
  /** @type {'pl' | 'pct' | 'value'} */
  #valueMode = 'pl';
  /** @type {'table' | 'line'} */
  #style = 'table';
  /** @type {{ position: Position, low: number, high: number, symbol: string, asOf: number } | null} Inputs of the last calculation. */
  #calc = null;
  #token = 0;
  /** @type {ResizeObserver | null} */
  #resize = null;
  /** Chart width the heatmap's columns were last fitted to. */
  #tableWidth = 0;

  /**
   * @param {{ serverCaps: import('../../services/serverInfo.js').ServerCapabilities }} deps
   */
  constructor({ serverCaps }) {
    this.serverCaps = serverCaps;
    const saved = loadJSON('options-calc', {}) ?? {};
    this.savedSymbol = typeof saved.symbol === 'string' ? saved.symbol : '';
    this.#valueMode = VALUE_MODES.some((m) => m.id === saved.valueMode) ? saved.valueMode : 'pl';
    this.#style = saved.style === 'line' ? 'line' : 'table';
  }

  /** @param {HTMLElement} root */
  mount(root) {
    this.chainPanel = new OptionChainPanel({ onPick: (pick) => this.#applyPick(pick) });

    // ---- underlying ----
    this.symbolInput = h('input', {
      class: 'opt-input opt-input--symbol',
      type: 'text',
      value: this.savedSymbol,
      placeholder: 'e.g. AAPL',
      autocomplete: 'off',
      spellcheck: 'false',
      'aria-label': 'Symbol',
      oninput: () => this.#renderSuggestions(),
      onkeydown: (event) => this.#onSymbolKey(event),
      onblur: () => window.setTimeout(() => (this.suggestions.hidden = true), 120),
    });
    this.suggestions = h('ul', { class: 'opt-suggest', role: 'listbox', hidden: true });
    this.getPriceBtn = h('button', { class: 'opt-btn opt-btn--secondary', type: 'button', onclick: () => this.#getPrice() }, 'Get price');
    this.spotInput = this.#numberInput('Current price', { step: '0.01', min: '0' });
    this.quoteInfo = h('span', { class: 'opt-hint' });

    // ---- option ----
    this.sideButtons = ['buy', 'write'].map((side) =>
      h('button', { class: 'opt-seg__btn', type: 'button', dataset: { side }, onclick: () => this.#setSide(side) }, side === 'buy' ? 'Buy' : 'Write'),
    );
    this.optionLabel = h('span', { class: 'opt-option-label is-empty' }, 'None selected');
    this.selectBtn = h('button', { class: 'opt-btn opt-btn--secondary', type: 'button', disabled: true, onclick: () => this.#openChain() }, 'Select');
    this.premiumInput = this.#numberInput('Price per option', { step: '0.01', min: '0' });
    this.contractsInput = this.#numberInput('Contracts', { step: '1', min: '1', value: '1' });
    this.totalLabel = h('span', { class: 'opt-label' }, 'Total cost');
    this.totalValue = h('span', { class: 'opt-total' }, '—');
    for (const input of [this.premiumInput, this.contractsInput]) input.addEventListener('input', () => this.#syncTotal());

    // ---- range + calculate ----
    this.lowInput = this.#numberInput('Lowest stock price', { step: '0.01', min: '0' });
    this.highInput = this.#numberInput('Highest stock price', { step: '0.01', min: '0' });
    this.calcBtn = h('button', { class: 'opt-btn opt-btn--primary', type: 'button', onclick: () => this.#calculate() }, 'Calculate');
    this.error = h('p', { class: 'opt-error', role: 'alert', hidden: true });
    for (const input of [this.spotInput, this.premiumInput, this.contractsInput, this.lowInput, this.highInput]) {
      input.addEventListener('keydown', (event) => event.key === 'Enter' && this.#calculate());
    }

    const offline = !this.serverCaps.market
      ? h('p', { class: 'opt-error' }, 'Option chains need the StoinksView server. Start it with "npm start" and reload.')
      : null;

    const form = h(
      'section',
      { class: 'opt-card opt-form', 'aria-label': 'Position' },
      h('h2', { class: 'opt-card__title' }, 'Underlying stock'),
      this.#row('Symbol', h('div', { class: 'opt-symbol' }, h('div', { class: 'opt-symbol__field' }, this.symbolInput, this.suggestions), this.getPriceBtn)),
      this.#row('Current price', h('div', { class: 'opt-inline' }, this.#money(this.spotInput), this.quoteInfo)),
      offline,
      h('h2', { class: 'opt-card__title' }, 'Option'),
      this.#row('Buy or write', h('div', { class: 'opt-seg', role: 'group', 'aria-label': 'Buy or write' }, this.sideButtons)),
      this.#row('Option', h('div', { class: 'opt-inline' }, this.optionLabel, this.selectBtn)),
      this.#row('Price per option', this.#money(this.premiumInput)),
      this.#row('Contracts', h('div', { class: 'opt-inline' }, this.contractsInput, h('span', { class: 'opt-hint' }, `× ${CONTRACT_SIZE} shares`))),
      h('div', { class: 'opt-row' }, this.totalLabel, this.totalValue),
      h('h2', { class: 'opt-card__title' }, 'Projection'),
      this.#row('Stock price range', h('div', { class: 'opt-inline' }, this.#money(this.lowInput), h('span', { class: 'opt-hint' }, 'to'), this.#money(this.highInput))),
      this.error,
      this.calcBtn,
    );

    // ---- summary ----
    this.summary = h(
      'section',
      { class: 'opt-card opt-summary', 'aria-label': 'Estimated returns' },
      h('h2', { class: 'opt-card__title' }, 'Estimated returns'),
      h('p', { class: 'opt-hint' }, 'Pick an option, enter contracts and a price range, then Calculate.'),
    );

    // ---- results ----
    this.ivSelect = h(
      'select',
      { class: 'opt-select', 'aria-label': 'Implied volatility change', onchange: () => ((this.#ivShift = Number(this.ivSelect.value)), this.#renderResults()) },
      IV_SHIFTS.map((shift) => h('option', { value: String(shift), selected: shift === 0 }, shift === 0 ? '±0%' : `${shift > 0 ? '+' : ''}${shift}%`)),
    );
    this.modeSelect = h(
      'select',
      {
        class: 'opt-select',
        'aria-label': 'Chart values',
        onchange: () => {
          this.#valueMode = /** @type {any} */ (this.modeSelect.value);
          this.#save();
          this.#renderResults();
        },
      },
      VALUE_MODES.map((mode) => h('option', { value: mode.id, selected: mode.id === this.#valueMode }, mode.label)),
    );
    this.styleButtons = ['table', 'line'].map((style) =>
      h(
        'button',
        {
          class: 'opt-seg__btn',
          type: 'button',
          dataset: { style },
          onclick: () => {
            this.#style = /** @type {any} */ (style);
            this.#save();
            this.#renderResults();
          },
        },
        style === 'table' ? 'Table' : 'Line',
      ),
    );
    this.chartHost = h('div', { class: 'opt-chart' });
    this.results = h(
      'section',
      { class: 'opt-card opt-results', hidden: true, 'aria-label': 'Projected returns' },
      h(
        'div',
        { class: 'opt-toolbar' },
        h('h2', { class: 'opt-card__title' }, 'Projected returns'),
        h(
          'div',
          { class: 'opt-toolbar__controls' },
          h('label', { class: 'opt-control' }, h('span', null, 'IV change'), this.ivSelect),
          h('div', { class: 'opt-control' }, h('span', null, 'Chart style'), h('div', { class: 'opt-seg opt-seg--small' }, this.styleButtons)),
          h('label', { class: 'opt-control' },h('span', null, 'Chart values'), this.modeSelect),
        ),
      ),
      this.chartHost,
      h('p', { class: 'opt-footnote' }),
    );
    this.footnote = /** @type {HTMLElement} */ (this.results.lastElementChild);

    root.append(
      h(
        'div',
        { class: 'opt-page' },
        h('header', { class: 'opt-page__head' }, h('h1', { class: 'opt-page__title' }, 'Options calculator'), h('p', { class: 'opt-hint' }, 'Estimate how an option position performs across stock prices and dates.')),
        h('div', { class: 'opt-grid' }, form, this.summary),
        this.results,
      ),
      this.chainPanel.el,
    );

    this.#setSide('buy');
    // Refit on resize: the line chart to the new width, the table to the number of columns that fit.
    this.#resize = new ResizeObserver(() => {
      if (!this.#calc || this.results.hidden) return;
      const width = this.chartHost.clientWidth;
      if (this.#style === 'line' || Math.abs(width - this.#tableWidth) >= HEAT_COLUMN_PX / 2) this.#renderResults();
    });
    this.#resize.observe(this.chartHost);
    if (!this.serverCaps.market) this.getPriceBtn.disabled = true;
    else if (this.savedSymbol) this.#getPrice();
  }

  unmount() {
    this.#token += 1;
    this.#resize?.disconnect();
    this.chainPanel?.close();
    this.chainPanel?.el.remove();
  }

  // ---- building blocks ----------------------------------------------------------------------

  /**
   * @param {string} label
   * @param {Record<string, string>} attrs
   * @returns {HTMLInputElement}
   */
  #numberInput(label, attrs) {
    return h('input', { class: 'opt-input', type: 'number', inputmode: 'decimal', 'aria-label': label, ...attrs });
  }

  /**
   * A label + control row.
   * @param {string} label
   * @param {Node} control
   */
  #row(label, control) {
    return h('div', { class: 'opt-row' }, h('span', { class: 'opt-label' }, label), control);
  }

  /**
   * Wrap an input with a "$" prefix.
   * @param {HTMLInputElement} input
   */
  #money(input) {
    return h('span', { class: 'opt-money' }, h('span', { class: 'opt-money__sign', 'aria-hidden': 'true' }, '$'), input);
  }

  #save() {
    saveJSON('options-calc', { symbol: this.#chain?.symbol ?? this.savedSymbol, valueMode: this.#valueMode, style: this.#style });
  }

  // ---- symbol ---------------------------------------------------------------------------------

  #renderSuggestions() {
    const query = this.symbolInput.value.trim();
    const results = query ? searchTickers(query, 6) : [];
    this.suggestions.replaceChildren(
      ...results.map((result) =>
        h(
          'li',
          {
            class: 'opt-suggest__item',
            role: 'option',
            onpointerdown: (event) => {
              event.preventDefault();
              this.symbolInput.value = result.symbol;
              this.suggestions.hidden = true;
              this.#getPrice();
            },
          },
          h('span', { class: 'opt-suggest__symbol' }, result.symbol),
          h('span', { class: 'opt-suggest__name' }, result.name),
        ),
      ),
    );
    this.suggestions.hidden = results.length === 0;
  }

  /** @param {KeyboardEvent} event */
  #onSymbolKey(event) {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.suggestions.hidden = true;
      this.#getPrice();
    } else if (event.key === 'Escape') {
      this.suggestions.hidden = true;
    }
  }

  /** Load the symbol's nearest chain: its quote fills the current price and enables "Select". */
  async #getPrice() {
    const symbol = this.symbolInput.value.trim().toUpperCase();
    if (!symbol) return this.#showError('Enter a stock symbol.');
    if (!/^[A-Z0-9.\-^=]{1,15}$/.test(symbol)) return this.#showError(`"${symbol}" is not a valid symbol.`);
    this.symbolInput.value = symbol;
    this.#showError('');
    const token = ++this.#token;
    this.getPriceBtn.disabled = true;
    this.quoteInfo.textContent = 'Loading…';
    this.quoteInfo.className = 'opt-hint';
    try {
      const chain = await fetchOptionChain(symbol);
      if (token !== this.#token) return;
      if (this.#chain?.symbol !== chain.symbol) this.#clearPick();
      this.#chain = chain;
      this.savedSymbol = chain.symbol;
      this.#save();
      if (chain.price > 0) this.spotInput.value = chain.price.toFixed(2);
      const change = Number.isFinite(chain.change) ? ` ${formatSignedPrice(chain.change, chain.currency)} (${formatPercent(chain.changePercent)})` : '';
      this.quoteInfo.textContent = `${chain.name}${change}`;
      this.quoteInfo.className = `opt-hint ${chain.change < 0 ? 'is-down' : chain.change > 0 ? 'is-up' : ''}`;
      this.selectBtn.disabled = false;
    } catch (error) {
      if (token !== this.#token) return;
      this.quoteInfo.textContent = '';
      this.selectBtn.disabled = true;
      this.#showError(error.status === 404 ? `No listed options found for ${symbol}.` : error.message || 'Could not load the price.');
    } finally {
      if (token === this.#token) this.getPriceBtn.disabled = !this.serverCaps.market;
    }
  }

  // ---- option ---------------------------------------------------------------------------------

  /** @param {'buy' | 'write'} side */
  #setSide(side) {
    this.#side = side;
    for (const button of this.sideButtons) button.classList.toggle('is-active', button.dataset.side === side);
    for (const button of this.sideButtons) button.setAttribute('aria-pressed', String(button.dataset.side === side));
    this.#syncTotal();
  }

  #openChain() {
    if (!this.#chain) return;
    this.chainPanel.open(this.#chain.symbol, this.#pick?.expiration ?? null);
  }

  /** @param {OptionPick} pick */
  #applyPick(pick) {
    this.#pick = pick;
    const { contract, type, expiration, chain } = pick;
    this.optionLabel.textContent = `${formatExpiration(expiration)} $${trimZeros(contract.strike)} ${type === 'call' ? 'Call' : 'Put'}`;
    this.optionLabel.classList.remove('is-empty');
    this.premiumInput.value = pick.price.toFixed(2);
    if (chain.price > 0) this.spotInput.value = chain.price.toFixed(2);
    const spot = Number(this.spotInput.value) || contract.strike;
    const years = yearsBetween(Date.now(), expiryCloseMs(expiration));
    const vol = impliedVol(type, pick.price, spot, contract.strike, years) ?? contract.iv ?? 0.5;
    const range = defaultRange(spot, contract.strike, vol, years);
    this.lowInput.value = trimZeros(range.low);
    this.highInput.value = trimZeros(range.high);
    this.#syncTotal();
    this.contractsInput.focus();
    this.contractsInput.select();
  }

  #clearPick() {
    this.#pick = null;
    this.optionLabel.textContent = 'None selected';
    this.optionLabel.classList.add('is-empty');
    this.premiumInput.value = '';
    this.#syncTotal();
  }

  #syncTotal() {
    const premium = Number(this.premiumInput.value);
    const contracts = Number(this.contractsInput.value);
    this.totalLabel.textContent = this.#side === 'buy' ? 'Total cost' : 'Total credit';
    this.totalValue.textContent = premium > 0 && contracts > 0 ? formatPrice(premium * contracts * CONTRACT_SIZE) : '—';
  }

  /** @param {string} message Empty hides the error. */
  #showError(message) {
    this.error.textContent = message;
    this.error.hidden = !message;
  }

  // ---- calculate ------------------------------------------------------------------------------

  #calculate() {
    const spot = Number(this.spotInput.value);
    const premium = Number(this.premiumInput.value);
    const contracts = Number(this.contractsInput.value);
    const low = Number(this.lowInput.value);
    const high = Number(this.highInput.value);
    if (!this.#pick) return this.#showError('Select an option first.');
    if (!(spot > 0)) return this.#showError('Enter the current stock price.');
    if (!(premium > 0)) return this.#showError('Enter the price per option.');
    if (!(Number.isInteger(contracts) && contracts >= 1)) return this.#showError('Contracts must be a whole number of at least 1.');
    if (!(low > 0 && high > low)) return this.#showError('Enter a stock price range where the low is above 0 and below the high.');
    this.#showError('');

    const { contract, type, expiration } = this.#pick;
    const expiryMs = expiryCloseMs(expiration);
    const now = Date.now();
    const years = yearsBetween(now, expiryMs);
    // Volatility implied by the entered price, so today's P/L at the current price is ~0.
    const vol = impliedVol(type, premium, spot, contract.strike, years) ?? contract.iv ?? 0.5;
    this.#calc = {
      position: { type, side: this.#side, strike: contract.strike, premium, contracts, spot, expiryMs, vol },
      low,
      high,
      symbol: this.#chain?.symbol ?? '',
      asOf: now,
    };
    this.results.hidden = false;
    this.#renderResults();
    this.results.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  /** Position with the IV shift applied. */
  #shiftedPosition() {
    const base = /** @type {NonNullable<typeof this.#calc>} */ (this.#calc).position;
    return { ...base, vol: Math.max(0.001, base.vol * (1 + this.#ivShift / 100)) };
  }

  #renderResults() {
    if (!this.#calc) return;
    const position = this.#shiftedPosition();
    for (const button of this.styleButtons) button.classList.toggle('is-active', button.dataset.style === this.#style);
    this.modeSelect.disabled = this.#style === 'line';
    this.#renderSummary(position);
    if (this.#style === 'table') this.#renderTable(position);
    else this.#renderLines(position);
    const ivNote = this.#ivShift ? ` (${this.#ivShift > 0 ? '+' : ''}${this.#ivShift}% applied)` : '';
    this.footnote.textContent =
      `Black-Scholes estimates using ${(position.vol * 100).toFixed(1)}% implied volatility${ivNote} and a ${(RISK_FREE_RATE * 100).toFixed(0)}% risk-free rate. ` +
      'Assumes European exercise and no dividends; actual prices will differ.';
  }

  /** @param {Position} position */
  #renderSummary(position) {
    const calc = /** @type {NonNullable<typeof this.#calc>} */ (this.#calc);
    const s = summarizePosition(position, calc.asOf);
    const money = (value) => (value === Infinity ? 'Unlimited' : formatPrice(value));
    const days = Math.max(0, Math.ceil((position.expiryMs - calc.asOf) / 86_400_000));
    const label = `${this.#side === 'buy' ? 'Long' : 'Short'} ${position.type} · ${this.optionLabel.textContent}`;
    const stat = (name, value, tone = '') => h('div', { class: 'opt-stat' }, h('dt', null, name), h('dd', { class: tone }, value));
    this.summary.replaceChildren(
      h('h2', { class: 'opt-card__title' }, 'Estimated returns'),
      h('p', { class: 'opt-hint' }, `${calc.symbol} ${label}`),
      h('p', { class: 'opt-hint' }, `As of ${FULL_DATE.format(calc.asOf)} (${calc.symbol} ${formatPrice(position.spot)})`),
      h(
        'dl',
        { class: 'opt-stats' },
        stat(this.#side === 'buy' ? 'Entry cost' : 'Entry credit', formatPrice(s.cost)),
        stat('Maximum risk', money(s.maxRisk), 'is-down'),
        stat('Maximum return', money(s.maxReturn), 'is-up'),
        stat('Breakeven at expiry', formatPrice(s.breakeven)),
        stat('Probability of profit', `${Math.round(s.probability * 100)}%`),
        stat('Implied volatility', `${(position.vol * 100).toFixed(1)}%`),
        stat('Days to expiry', String(days)),
      ),
    );
  }

  /**
   * Heatmap: stock prices down the side, dates across the top, P/L as color.
   * @param {Position} position
   */
  #renderTable(position) {
    const calc = /** @type {NonNullable<typeof this.#calc>} */ (this.#calc);
    // As many date columns as fit beside the price and +/-% columns, so the table never scrolls sideways.
    const width = this.chartHost.clientWidth || 800;
    const maxColumns = Math.max(2, Math.min(24, Math.floor((width - HEAT_FIXED_PX) / HEAT_COLUMN_PX)));
    this.#tableWidth = width;
    const { dates, prices, cells } = buildProjection(position, { low: calc.low, high: calc.high, nowMs: calc.asOf, maxColumns });
    const multiYear = dates[0].year !== dates.at(-1).year;
    const maxAbs = Math.max(1, ...cells.flat().map((c) => Math.abs(c.pl)));

    // Month header: consecutive columns in the same month share one cell.
    const months = [];
    for (const date of dates) {
      const key = `${date.year}-${date.month}`;
      const last = months.at(-1);
      if (last?.key === key) last.span += 1;
      else {
        const name = MONTH.format(Date.UTC(date.year, date.month - 1, 1));
        months.push({ key, span: 1, label: multiYear ? `${name} '${String(date.year).slice(2)}` : name });
      }
    }
    const dateLabel = (d) => FULL_DATE.format(Date.UTC(d.year, d.month - 1, d.day));

    const head = h(
      'thead',
      null,
      h('tr', null, h('th', { class: 'opt-heat__corner' }), months.map((m) => h('th', { class: 'opt-heat__month', colspan: String(m.span) }, m.label)), h('th', { class: 'opt-heat__corner' })),
      h(
        'tr',
        null,
        h('th', { class: 'opt-heat__rowhead', scope: 'col' }, calc.symbol),
        dates.map((d, i) => h('th', { scope: 'col', class: d.isExpiry ? 'opt-heat__exp' : '', title: i === 0 ? 'Now' : dateLabel(d) }, d.isExpiry ? 'Exp' : String(d.day))),
        h('th', { scope: 'col', class: 'opt-heat__chg' }, '+/−%'),
      ),
    );

    const body = h(
      'tbody',
      null,
      prices.map((row, r) =>
        h(
          'tr',
          { class: row.isSpot ? 'is-spot' : '' },
          h('th', { scope: 'row', class: 'opt-heat__rowhead' }, formatPrice(row.price)),
          cells[r].map((cell, c) => {
            const ratio = Math.min(1, Math.abs(cell.pl) / maxAbs);
            const neutral = Math.abs(cell.pl) < maxAbs * 0.005;
            const alpha = neutral ? 0 : 0.12 + 0.78 * Math.sqrt(ratio);
            const rgb = cell.pl >= 0 ? '0, 200, 5' : '255, 80, 0';
            const d = dates[c];
            return h(
              'td',
              {
                class: 'opt-heat__cell',
                style: { background: neutral ? 'var(--surface-2)' : `rgba(${rgb}, ${alpha.toFixed(3)})` },
                title:
                  `${calc.symbol} at ${formatPrice(row.price)} on ${c === 0 ? 'now' : dateLabel(d)}${d.isExpiry ? ' (expiry)' : ''}\n` +
                  `Option value ${formatPrice(cell.value)} · P/L ${formatSignedPrice(cell.pl)} (${formatPercent(cell.pct)})`,
              },
              this.#cellText(cell),
            );
          }),
          h('td', { class: 'opt-heat__chg' }, formatPercent(((row.price - position.spot) / position.spot) * 100)),
        ),
      ),
    );

    this.chartHost.replaceChildren(
      h('div', { class: 'opt-heat__scroll' }, h('table', { class: 'opt-heat' }, head, body)),
      h(
        'div',
        { class: 'opt-heat__legend' },
        h('span', { class: 'opt-heat__swatch', style: { background: 'rgba(255, 80, 0, 0.9)' } }),
        `Loss (up to ${formatSignedPrice(-Math.max(0, -Math.min(...cells.flat().map((c) => c.pl))))})`,
        h('span', { class: 'opt-heat__swatch', style: { background: 'var(--surface-2)' } }),
        'Break even',
        h('span', { class: 'opt-heat__swatch', style: { background: 'rgba(0, 200, 5, 0.9)' } }),
        `Profit (up to ${formatSignedPrice(Math.max(0, ...cells.flat().map((c) => c.pl)))})`,
      ),
    );
  }

  /** @param {import('../../utils/optionMath.js').ProjectionCell} cell */
  #cellText(cell) {
    if (this.#valueMode === 'value') return cell.value >= 100 ? cell.value.toFixed(0) : cell.value.toFixed(2);
    if (this.#valueMode === 'pct') return `${Math.round(cell.pct)}%`;
    return compactSigned(cell.pl);
  }

  /**
   * Line view: P/L against stock price, one line per date (now → expiry), with a hover readout.
   * @param {Position} position
   */
  #renderLines(position) {
    const calc = /** @type {NonNullable<typeof this.#calc>} */ (this.#calc);
    const width = Math.max(320, this.chartHost.clientWidth || 800);
    const height = 340;
    const pad = { top: 16, right: 16, bottom: 36, left: 72 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;

    // Up to four dates: now, two in between, expiry.
    const span = position.expiryMs - calc.asOf;
    const moments = span > 0 ? [0, 1 / 3, 2 / 3, 1].map((f) => calc.asOf + f * span) : [position.expiryMs];
    const sign = position.side === 'buy' ? 1 : -1;
    const scale = CONTRACT_SIZE * position.contracts;
    const steps = 160;
    const xs = Array.from({ length: steps + 1 }, (_, i) => calc.low + ((calc.high - calc.low) * i) / steps);
    const series = moments.map((ms, i) => ({
      label: i === moments.length - 1 ? `Expiry ${FULL_DATE.format(ms)}` : i === 0 ? 'Today' : FULL_DATE.format(ms),
      color: LINE_COLORS[LINE_COLORS.length - moments.length + i],
      ys: xs.map((x) => sign * (bsPrice(position.type, x, position.strike, yearsBetween(ms, position.expiryMs), RISK_FREE_RATE, position.vol) - position.premium) * scale),
    }));
    const all = series.flatMap((s) => s.ys);
    let yMin = Math.min(0, ...all);
    let yMax = Math.max(0, ...all);
    const yPad = (yMax - yMin) * 0.06 || 1;
    yMin -= yPad;
    yMax += yPad;
    const sx = (x) => pad.left + ((x - calc.low) / (calc.high - calc.low)) * plotW;
    const sy = (y) => pad.top + ((yMax - y) / (yMax - yMin)) * plotH;

    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs = {}, text) => {
      const node = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
      if (text !== undefined) node.textContent = text;
      return node;
    };
    const svg = el('svg', { width, height, viewBox: `0 0 ${width} ${height}`, class: 'opt-lines', role: 'img', 'aria-label': 'Profit and loss by stock price' });

    // Grid + axes (recessive).
    for (const tick of niceTicks(yMin, yMax, 6)) {
      svg.append(el('line', { x1: pad.left, x2: width - pad.right, y1: sy(tick), y2: sy(tick), class: tick === 0 ? 'opt-lines__zero' : 'opt-lines__grid' }));
      svg.append(el('text', { x: pad.left - 8, y: sy(tick) + 4, class: 'opt-lines__tick', 'text-anchor': 'end' }, compactSigned(tick)));
    }
    for (const tick of niceTicks(calc.low, calc.high, Math.max(3, Math.floor(plotW / 90)))) {
      svg.append(el('text', { x: sx(tick), y: height - 12, class: 'opt-lines__tick', 'text-anchor': 'middle' }, formatPrice(tick)));
    }
    if (position.spot >= calc.low && position.spot <= calc.high) {
      svg.append(el('line', { x1: sx(position.spot), x2: sx(position.spot), y1: pad.top, y2: pad.top + plotH, class: 'opt-lines__spot' }));
      svg.append(el('text', { x: sx(position.spot) + 4, y: pad.top + 10, class: 'opt-lines__tick' }, `Now ${formatPrice(position.spot)}`));
    }
    for (const s of series) {
      const d = s.ys.map((y, i) => `${i ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${sy(y).toFixed(1)}`).join('');
      svg.append(el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round' }));
    }

    // Hover: crosshair + tooltip with each line's P/L at the pointer's price.
    const cross = el('line', { y1: pad.top, y2: pad.top + plotH, class: 'opt-lines__cross', visibility: 'hidden' });
    const dots = series.map((s) => el('circle', { r: 4, fill: s.color, stroke: 'var(--surface-1)', 'stroke-width': 2, visibility: 'hidden' }));
    svg.append(cross, ...dots);
    const hit = el('rect', { x: pad.left, y: pad.top, width: plotW, height: plotH, fill: 'transparent' });
    svg.append(hit);
    const tip = h('div', { class: 'opt-tip', hidden: true });
    const wrap = h('div', { class: 'opt-lines__wrap' }, svg, tip);
    hit.addEventListener('pointermove', (event) => {
      const rect = svg.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const i = Math.round(((px - pad.left) / plotW) * steps);
      if (i < 0 || i > steps) return;
      const x = sx(xs[i]);
      cross.setAttribute('x1', x);
      cross.setAttribute('x2', x);
      cross.setAttribute('visibility', 'visible');
      dots.forEach((dot, k) => {
        dot.setAttribute('cx', x);
        dot.setAttribute('cy', sy(series[k].ys[i]));
        dot.setAttribute('visibility', 'visible');
      });
      tip.replaceChildren(
        h('div', { class: 'opt-tip__head' }, `${calc.symbol} at ${formatPrice(xs[i])}`),
        ...series.map((s) => h('div', { class: 'opt-tip__row' }, h('span', { class: 'opt-tip__key', style: { background: s.color } }), h('span', null, s.label), h('strong', null, formatSignedPrice(s.ys[i])))),
      );
      tip.hidden = false;
      const left = x + 14 + 220 > width ? x - 14 - tip.offsetWidth : x + 14;
      tip.style.left = `${left}px`;
      tip.style.top = `${pad.top}px`;
    });
    hit.addEventListener('pointerleave', () => {
      cross.setAttribute('visibility', 'hidden');
      dots.forEach((dot) => dot.setAttribute('visibility', 'hidden'));
      tip.hidden = true;
    });

    const legend = h(
      'div',
      { class: 'opt-heat__legend' },
      series.map((s) => [h('span', { class: 'opt-lines__key', style: { background: s.color } }), s.label]),
    );
    this.chartHost.replaceChildren(legend, wrap);
  }
}

/**
 * "1.2K", "-518", "+15.3K".
 * @param {number} value
 * @returns {string}
 */
function compactSigned(value) {
  const abs = Math.abs(value);
  const sign = value < -0.5 ? '-' : '';
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}K`;
  return `${sign}${Math.round(abs)}`;
}

/**
 * @param {number} value
 * @returns {string} e.g. 81 → "81", 82.5 → "82.5".
 */
function trimZeros(value) {
  return String(Math.round(value * 100) / 100);
}

/**
 * Round tick values covering [min, max].
 * @param {number} min
 * @param {number} max
 * @param {number} count Rough number of ticks.
 * @returns {number[]}
 */
function niceTicks(min, max, count) {
  const raw = (max - min) / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const unit = raw / power;
  const step = (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
  const ticks = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) ticks.push(Math.round(t / step) * step);
  return ticks;
}
