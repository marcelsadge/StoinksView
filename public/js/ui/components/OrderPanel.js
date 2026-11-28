import { h } from '../dom.js';
import { icon } from '../icons.js';
import { formatPrice, formatShares, roundTo } from '../../utils/format.js';

/**
 * Robinhood-style order card (market orders, dollars or shares) wired to the paper portfolio.
 * Flow: form → review → filled.
 */
export class OrderPanel {
  #side = 'buy';
  #unit = 'dollars';
  #step = 'form';
  #price = null;
  #pending = null;
  #lastOrder = null;
  #off = null;

  constructor({ symbol, portfolio }) {
    this.symbol = symbol;
    this.portfolio = portfolio;
    this.el = h('div', { class: 'order-card' });
    this.#render();
    this.#off = portfolio.on('change', () => this.#refreshAccount());
  }

  setPrice(price) {
    this.#price = price;
    if (this.marketPriceEl) this.marketPriceEl.textContent = formatPrice(price);
    this.#refreshEstimate();
  }

  destroy() {
    this.#off?.();
  }

  #render() {
    const tabs = h(
      'div',
      { class: 'order-card__tabs', role: 'tablist' },
      ['buy', 'sell'].map((side) =>
        h(
          'button',
          {
            class: `order-card__tab${side === this.#side ? ' is-active' : ''}`,
            type: 'button',
            role: 'tab',
            'aria-selected': String(side === this.#side),
            onclick: () => {
              this.#side = side;
              this.#step = 'form';
              this.#render();
            },
          },
          `${side === 'buy' ? 'Buy' : 'Sell'} ${this.symbol}`,
        ),
      ),
    );
    this.body = h('div', { class: 'order-card__body' });
    this.footer = h('div', { class: 'order-card__footer' });
    this.el.replaceChildren(tabs, this.body, this.footer);
    if (this.#step === 'review') this.#renderReview();
    else if (this.#step === 'done') this.#renderDone();
    else this.#renderForm();
    this.#refreshAccount();
  }

  #renderForm() {
    const dollars = this.#unit === 'dollars';
    this.amountInput = h('input', {
      class: 'input order-input',
      inputmode: 'decimal',
      placeholder: dollars ? '$0.00' : '0',
      'aria-label': dollars ? 'Amount in dollars' : 'Number of shares',
      oninput: () => this.#refreshEstimate(),
      onkeydown: (event) => {
        if (event.key === 'Enter') this.#review();
      },
    });
    const unitSelect = h(
      'select',
      {
        class: 'input order-select',
        'aria-label': 'Order in dollars or shares',
        onchange: (event) => {
          this.#unit = event.target.value;
          this.#renderForm();
        },
      },
      h('option', { value: 'dollars' }, 'Dollars'),
      h('option', { value: 'shares' }, 'Shares'),
    );
    unitSelect.value = this.#unit;
    this.marketPriceEl = h('span', {}, formatPrice(this.#price));
    this.estimateValue = h('span', {}, '—');
    this.errorEl = h('p', { class: 'order-error', hidden: true });
    const estimateLabel = dollars ? 'Est. quantity' : this.#side === 'buy' ? 'Estimated cost' : 'Estimated credit';

    this.body.replaceChildren(
      row('Order type', h('span', { class: 'order-static' }, 'Market order')),
      row(this.#side === 'buy' ? 'Buy in' : 'Sell in', unitSelect),
      row(dollars ? 'Amount' : 'Shares', this.amountInput),
      h('div', { class: 'order-row order-row--muted' }, h('span', {}, 'Market price'), this.marketPriceEl),
      h('div', { class: 'order-divider' }),
      h('div', { class: 'order-row order-row--strong' }, h('span', {}, estimateLabel), this.estimateValue),
      this.errorEl,
      h('button', { class: 'btn btn--accent btn--block', type: 'button', onclick: () => this.#review() }, 'Review order'),
    );
    this.#refreshEstimate();
  }

  #quantities() {
    const raw = Number.parseFloat(String(this.amountInput?.value ?? '').replace(/[$,\s]/g, ''));
    if (!(raw > 0) || !(this.#price > 0)) return null;
    if (this.#unit === 'dollars') return { shares: roundTo(raw / this.#price, 6), total: roundTo(raw, 2) };
    return { shares: roundTo(raw, 6), total: roundTo(raw * this.#price, 2) };
  }

  #refreshEstimate() {
    if (!this.estimateValue?.isConnected) return;
    const q = this.#quantities();
    const dollars = this.#unit === 'dollars';
    if (!q) this.estimateValue.textContent = dollars ? '0' : '$0.00';
    else this.estimateValue.textContent = dollars ? formatShares(q.shares) : formatPrice(q.total);
  }

  #review() {
    const q = this.#quantities();
    if (!q) return this.#showError(this.#price > 0 ? 'Enter an amount greater than zero.' : 'Waiting for a market price…');
    if (this.#side === 'buy' && q.total > this.portfolio.cash + 1e-9) {
      return this.#showError(`Not enough buying power (${formatPrice(this.portfolio.cash)} available).`);
    }
    const owned = this.portfolio.getPosition(this.symbol)?.shares ?? 0;
    if (this.#side === 'sell' && q.shares > owned + 1e-9) {
      return this.#showError(owned ? `You can sell up to ${formatShares(owned)} shares.` : `You don't own any ${this.symbol}.`);
    }
    this.#pending = q;
    this.#step = 'review';
    this.#renderReview();
  }

  #renderReview() {
    const q = this.#pending;
    const verb = this.#side === 'buy' ? 'buy' : 'sell';
    this.body.replaceChildren(
      h(
        'p',
        { class: 'order-summary' },
        `You're placing a market order to ${verb} ${formatShares(q.shares)} share${q.shares === 1 ? '' : 's'} of ${this.symbol} ` +
          `for about ${formatPrice(q.total)}. This is paper trading, so no real money moves.`,
      ),
      h('button', { class: 'btn btn--accent btn--block', type: 'button', onclick: () => this.#submit() }, `Submit ${verb}`),
      h(
        'button',
        {
          class: 'btn btn--ghost btn--block',
          type: 'button',
          onclick: () => {
            this.#step = 'form';
            this.#renderForm();
          },
        },
        'Edit',
      ),
    );
  }

  #submit() {
    const q = this.#pending;
    try {
      this.#lastOrder =
        this.#side === 'buy'
          ? this.portfolio.buy(this.symbol, q.shares, this.#price)
          : this.portfolio.sell(this.symbol, q.shares, this.#price);
      this.#step = 'done';
      this.#renderDone();
    } catch (error) {
      this.#step = 'form';
      this.#renderForm();
      this.#showError(error.message);
    }
  }

  #renderDone() {
    const order = this.#lastOrder;
    this.body.replaceChildren(
      h(
        'div',
        { class: 'order-done' },
        h('div', { class: 'order-done__icon', html: icon('check', 22) }),
        h('div', { class: 'order-done__title' }, 'Order filled'),
        h(
          'p',
          { class: 'order-summary' },
          `${order.side === 'buy' ? 'Bought' : 'Sold'} ${formatShares(order.shares)} ${order.symbol} at ${formatPrice(order.price)} (${formatPrice(order.total)}).`,
        ),
      ),
      h(
        'button',
        {
          class: 'btn btn--accent btn--block',
          type: 'button',
          onclick: () => {
            this.#step = 'form';
            this.#renderForm();
          },
        },
        'Done',
      ),
    );
  }

  #refreshAccount() {
    if (!this.footer) return;
    const owned = this.portfolio.getPosition(this.symbol)?.shares ?? 0;
    this.footer.textContent =
      this.#side === 'buy'
        ? `${formatPrice(this.portfolio.cash)} buying power available`
        : `${formatShares(owned)} share${owned === 1 ? '' : 's'} available`;
  }

  #showError(message) {
    if (!this.errorEl?.isConnected) return;
    this.errorEl.textContent = message;
    this.errorEl.hidden = false;
  }
}

function row(label, control) {
  return h('div', { class: 'order-row' }, h('span', { class: 'order-row__label' }, label), control);
}
