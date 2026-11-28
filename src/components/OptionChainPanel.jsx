import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { formatPrice } from '../utils/format.js';
import { fetchOptionChain, midPrice } from '../services/marketData/OptionChains.js';

/** @typedef {import('../services/marketData/OptionChains.js').OptionChain} OptionChain */
/** @typedef {import('../services/marketData/OptionChains.js').OptionContract} OptionContract */

/**
 * What the user picked from the chain.
 * @typedef {object} OptionPick
 * @property {'call' | 'put'} type
 * @property {OptionContract} contract
 * @property {number} price The clicked bid, mid or ask.
 * @property {number} expiration Expiration date (epoch ms, 00:00 UTC).
 * @property {OptionChain} chain The chain it came from (for the underlying price).
 */

const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

/**
 * Expiration label: "Dec 4", or "Jan 15 '27" outside the current year.
 * @param {number} ms
 * @returns {string}
 */
export function formatExpiration(ms) {
  const label = shortDate.format(ms);
  const year = new Date(ms).getUTCFullYear();
  return year === new Date().getUTCFullYear() ? label : `${label} '${String(year).slice(2)}`;
}

/**
 * "Choose an option" drawer: expiration tabs across the top, then calls | strike | puts with bid,
 * mid and ask. Clicking any price picks that contract at that price. A "Last" row marks where the
 * underlying trades, and the table scrolls there on open.
 *
 * Stays mounted while closed, so reopening it for the same symbol keeps the expiration tabs.
 * @param {object} props
 * @param {boolean} props.open
 * @param {string} props.symbol
 * @param {number | null} props.initialExpiration Expiration to start on when it opens (e.g. the selected option's).
 * @param {(pick: OptionPick) => void} props.onPick
 * @param {() => void} props.onClose
 */
export function OptionChainPanel({ open, symbol, initialExpiration, onPick, onClose }) {
  const [expiration, setExpiration] = useState(/** @type {number | null} */ (null));
  const [chain, setChain] = useState(/** @type {OptionChain | null} */ (null));
  const [view, setView] = useState(/** @type {{ state: 'loading' | 'ready' | 'error', message?: string }} */ ({ state: 'loading' }));
  const token = useRef(0);
  const panelRef = useRef(null);
  const bodyRef = useRef(null);
  const datesRef = useRef(null);
  const spotRowRef = useRef(null);
  const returnFocus = useRef(/** @type {Element | null} */ (null));

  /** @param {number | null} exp */
  const load = async (exp) => {
    const mine = ++token.current;
    setExpiration(exp);
    setView({ state: 'loading' });
    try {
      const next = await fetchOptionChain(symbol, exp);
      if (mine !== token.current) return;
      setChain(next);
      setExpiration(next.expiration);
      setView({ state: 'ready' });
    } catch (error) {
      if (mine !== token.current) return;
      setView({ state: 'error', message: error.message || 'Could not load options' });
    }
  };

  // Opening: remember the focus to restore, focus the panel and load; closing: drop pending loads.
  useEffect(() => {
    if (!open) return undefined;
    returnFocus.current = document.activeElement;
    panelRef.current?.focus();
    if (chain && chain.symbol !== symbol) setChain(null);
    load(initialExpiration);
    return () => {
      token.current += 1;
      if (returnFocus.current instanceof HTMLElement) returnFocus.current.focus();
    };
    // Only (re)opening loads; tab clicks load directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the active expiration tab in view.
  useEffect(() => {
    datesRef.current?.querySelector('.is-active')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [expiration, chain]);

  /** @param {ScrollBehavior} behavior */
  const scrollToSpot = (behavior) => {
    const row = spotRowRef.current;
    const body = bodyRef.current;
    if (!row || !body) return;
    body.scrollTo({ top: Math.max(0, row.offsetTop - body.clientHeight / 2), behavior });
  };
  useLayoutEffect(() => {
    if (open && view.state === 'ready') requestAnimationFrame(() => scrollToSpot('auto'));
  }, [open, view.state, chain]);

  const showDates = chain && chain.symbol === symbol;
  let body;
  let hasSpot = false;
  if (view.state === 'loading') body = <div className="opt-chain__status">Loading option chain…</div>;
  else if (view.state === 'error') body = <div className="opt-chain__status is-error">{view.message}</div>;
  else if (chain) {
    const table = renderTable(chain, (pick) => {
      onPick(pick);
      onClose();
    }, spotRowRef);
    hasSpot = table.hasSpot;
    body = table.node;
  }

  return (
    <div className="opt-chain-layer" hidden={!open} onPointerDown={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div className="opt-chain" role="dialog" aria-modal="true" aria-labelledby="opt-chain-title" tabIndex={-1} ref={panelRef}>
        <div className="opt-chain__head">
          <h2 className="opt-chain__title" id="opt-chain-title">
            {symbol ? `Choose an option · ${symbol}` : 'Choose an option'}
          </h2>
          <button className="opt-chain__close" type="button" aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="opt-chain__dates" role="tablist" aria-label="Expiration dates" ref={datesRef}>
          {showDates
            ? chain.expirations.map((ms) => (
                <button
                  key={ms}
                  className={`opt-chain__date${ms === expiration ? ' is-active' : ''}`}
                  type="button"
                  role="tab"
                  aria-selected={ms === expiration}
                  onClick={() => ms !== expiration && load(ms)}
                >
                  {formatExpiration(ms)}
                </button>
              ))
            : null}
        </div>
        <p className="opt-chain__note">{showDates ? `${chain.name} · Prices from Yahoo Finance, may be delayed ~15 minutes` : ''}</p>
        <div className="opt-chain__body" ref={bodyRef}>
          {body}
        </div>
        <div className="opt-chain__foot">
          <button className="opt-chain__jump" type="button" hidden={view.state !== 'ready' || !hasSpot} onClick={() => scrollToSpot('smooth')}>
            Jump to current price
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Calls | strike | puts table with a "Last" row where the underlying trades.
 * @param {OptionChain} chain
 * @param {(pick: OptionPick) => void} pick
 * @param {import('react').RefObject<HTMLTableRowElement | null>} spotRowRef Gets the "Last" row.
 * @returns {{ node: import('react').ReactNode, hasSpot: boolean }}
 */
function renderTable(chain, pick, spotRowRef) {
  const callsByStrike = new Map(chain.calls.map((c) => [c.strike, c]));
  const putsByStrike = new Map(chain.puts.map((c) => [c.strike, c]));
  const strikes = [...new Set([...callsByStrike.keys(), ...putsByStrike.keys()])].sort((a, b) => a - b);
  const spot = chain.price;
  const { currency } = chain;
  if (!strikes.length) return { node: <div className="opt-chain__status">No contracts listed for this date.</div>, hasSpot: false };

  /**
   * Bid / mid / ask cells for one side of a strike.
   * @param {OptionContract | undefined} contract
   * @param {'call' | 'put'} type
   */
  const sideCells = (contract, type) => {
    const values = contract ? [contract.bid, midPrice(contract), contract.ask] : [NaN, NaN, NaN];
    return ['bid', 'mid', 'ask'].map((kind, i) => {
      const value = values[i];
      if (!contract || !(value > 0)) {
        return (
          <td key={kind} className="opt-chain__cell is-empty">
            –
          </td>
        );
      }
      return (
        <td key={kind} className={`opt-chain__cell is-${kind}`}>
          <button
            type="button"
            className="opt-chain__price"
            title={`${type === 'call' ? 'Call' : 'Put'} $${contract.strike} at ${kind} ${formatPrice(value, currency)}`}
            onClick={() => pick({ type, contract, price: value, expiration: chain.expiration, chain })}
          >
            {value.toFixed(2)}
          </button>
        </td>
      );
    });
  };

  let spotInserted = !(spot > 0);
  let hasSpot = false;
  const rows = strikes.map((strike) => {
    let spotRow = null;
    if (!spotInserted && strike > spot) {
      spotInserted = true;
      hasSpot = true;
      spotRow = (
        <tr className="opt-chain__spot" ref={spotRowRef}>
          <td colSpan={7}>{`Last: ${formatPrice(spot, currency)}`}</td>
        </tr>
      );
    }
    return (
      <Fragment key={strike}>
        {spotRow}
        <tr className={`${spot > 0 && strike < spot ? 'call-itm' : ''}${spot > 0 && strike > spot ? ' put-itm' : ''}`.trim() || undefined}>
          {sideCells(callsByStrike.get(strike), 'call')}
          <td className="opt-chain__strike">{strike.toFixed(2)}</td>
          {sideCells(putsByStrike.get(strike), 'put')}
        </tr>
      </Fragment>
    );
  });

  return {
    hasSpot,
    node: (
      <table className="opt-chain__table">
        <thead>
          <tr>
            <th colSpan={3} className="opt-chain__group">
              Calls
            </th>
            <th className="opt-chain__group" />
            <th colSpan={3} className="opt-chain__group">
              Puts
            </th>
          </tr>
          <tr>
            {['Bid', 'Mid', 'Ask', 'Strike', 'Bid', 'Mid', 'Ask'].map((label, i) => (
              <th key={i} scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    ),
  };
}
