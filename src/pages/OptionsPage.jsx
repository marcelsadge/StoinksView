import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { searchTickers } from '../data/tickers.js';
import { loadJSON, saveJSON } from '../utils/storage.js';
import { formatPercent, formatPrice, formatSignedPrice } from '../utils/format.js';
import { fetchOptionChain } from '../services/marketData/OptionChains.js';
import { useServices } from '../app/context.js';
import { OptionChainPanel, formatExpiration } from '../components/OptionChainPanel.jsx';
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
} from '../utils/optionMath.js';

/** @typedef {import('../components/OptionChainPanel.jsx').OptionPick} OptionPick */
/** @typedef {import('../services/marketData/OptionChains.js').OptionChain} OptionChain */
/** @typedef {import('../utils/optionMath.js').Position} Position */
/** @typedef {{ position: Position, low: number, high: number, symbol: string, asOf: number, label: string }} Calc Inputs of the last calculation. */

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
export function OptionsPage() {
  const { serverCaps } = useServices();
  const [saved] = useState(() => loadJSON('options-calc', {}) ?? {});
  const savedSymbol = useRef(typeof saved.symbol === 'string' ? saved.symbol : '');
  const [valueMode, setValueMode] = useState(VALUE_MODES.some((m) => m.id === saved.valueMode) ? saved.valueMode : 'pl');
  const [style, setStyle] = useState(saved.style === 'line' ? 'line' : 'table');

  const [symbolText, setSymbolText] = useState(savedSymbol.current);
  const [suggestions, setSuggestions] = useState(/** @type {{ symbol: string, name: string }[]} */ ([]));
  const [spot, setSpot] = useState('');
  const [quoteInfo, setQuoteInfo] = useState({ text: '', tone: '' });
  const [loadingPrice, setLoadingPrice] = useState(false);
  const [chain, setChain] = useState(/** @type {OptionChain | null} */ (null));
  const [chainOpen, setChainOpen] = useState(false);
  const [selectable, setSelectable] = useState(false);

  const [side, setSide] = useState(/** @type {'buy' | 'write'} */ ('buy'));
  const [pick, setPick] = useState(/** @type {OptionPick | null} */ (null));
  const [premium, setPremium] = useState('');
  const [contracts, setContracts] = useState('1');
  const [low, setLow] = useState('');
  const [high, setHigh] = useState('');
  const [error, setError] = useState('');

  const [ivShift, setIvShift] = useState(0);
  const [calc, setCalc] = useState(/** @type {Calc | null} */ (null));
  const [calcSeq, setCalcSeq] = useState(0);
  const token = useRef(0);
  const contractsRef = useRef(null);
  const resultsRef = useRef(null);
  const chartHostRef = useRef(null);
  const [hostWidth, setHostWidth] = useState(0);

  const save = (patch = {}) => saveJSON('options-calc', { symbol: chain?.symbol ?? savedSymbol.current, valueMode, style, ...patch });
  const optionLabel = pick ? `${formatExpiration(pick.expiration)} $${trimZeros(pick.contract.strike)} ${pick.type === 'call' ? 'Call' : 'Put'}` : '';

  /** Load the symbol's nearest chain: its quote fills the current price and enables "Select". */
  const getPrice = async (text = symbolText) => {
    const symbol = text.trim().toUpperCase();
    if (!symbol) return setError('Enter a stock symbol.');
    if (!/^[A-Z0-9.\-^=]{1,15}$/.test(symbol)) return setError(`"${symbol}" is not a valid symbol.`);
    setSymbolText(symbol);
    setError('');
    const mine = ++token.current;
    setLoadingPrice(true);
    setQuoteInfo({ text: 'Loading…', tone: '' });
    try {
      const next = await fetchOptionChain(symbol);
      if (mine !== token.current) return;
      if (chain?.symbol !== next.symbol) clearPick();
      setChain(next);
      setSelectable(true);
      savedSymbol.current = next.symbol;
      saveJSON('options-calc', { symbol: next.symbol, valueMode, style });
      if (next.price > 0) setSpot(next.price.toFixed(2));
      const change = Number.isFinite(next.change) ? ` ${formatSignedPrice(next.change, next.currency)} (${formatPercent(next.changePercent)})` : '';
      setQuoteInfo({ text: `${next.name}${change}`, tone: next.change < 0 ? 'is-down' : next.change > 0 ? 'is-up' : '' });
    } catch (err) {
      if (mine !== token.current) return;
      setQuoteInfo({ text: '', tone: '' });
      setSelectable(false);
      setError(err.status === 404 ? `No listed options found for ${symbol}.` : err.message || 'Could not load the price.');
    } finally {
      if (mine === token.current) setLoadingPrice(false);
    }
  };

  // Look the saved symbol up again on open; drop late responses on leave.
  useEffect(() => {
    if (serverCaps.market && savedSymbol.current) getPrice(savedSymbol.current);
    return () => {
      token.current += 1;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** @param {OptionPick} next */
  const applyPick = (next) => {
    setPick(next);
    const { contract, type, expiration } = next;
    setPremium(next.price.toFixed(2));
    let spotValue = Number(spot);
    if (next.chain.price > 0) {
      setSpot(next.chain.price.toFixed(2));
      spotValue = Number(next.chain.price.toFixed(2));
    }
    const s = spotValue || contract.strike;
    const years = yearsBetween(Date.now(), expiryCloseMs(expiration));
    const vol = impliedVol(type, next.price, s, contract.strike, years) ?? contract.iv ?? 0.5;
    const range = defaultRange(s, contract.strike, vol, years);
    setLow(trimZeros(range.low));
    setHigh(trimZeros(range.high));
    requestAnimationFrame(() => {
      contractsRef.current?.focus();
      contractsRef.current?.select();
    });
  };

  const clearPick = () => {
    setPick(null);
    setPremium('');
  };

  const calculate = () => {
    const s = Number(spot);
    const p = Number(premium);
    const n = Number(contracts);
    const lo = Number(low);
    const hi = Number(high);
    if (!pick) return setError('Select an option first.');
    if (!(s > 0)) return setError('Enter the current stock price.');
    if (!(p > 0)) return setError('Enter the price per option.');
    if (!(Number.isInteger(n) && n >= 1)) return setError('Contracts must be a whole number of at least 1.');
    if (!(lo > 0 && hi > lo)) return setError('Enter a stock price range where the low is above 0 and below the high.');
    setError('');

    const { contract, type, expiration } = pick;
    const expiryMs = expiryCloseMs(expiration);
    const now = Date.now();
    const years = yearsBetween(now, expiryMs);
    // Volatility implied by the entered price, so today's P/L at the current price is ~0.
    const vol = impliedVol(type, p, s, contract.strike, years) ?? contract.iv ?? 0.5;
    setCalc({
      position: { type, side, strike: contract.strike, premium: p, contracts: n, spot: s, expiryMs, vol },
      low: lo,
      high: hi,
      symbol: chain?.symbol ?? '',
      asOf: now,
      label: optionLabel,
    });
    setCalcSeq((n2) => n2 + 1);
  };

  useEffect(() => {
    if (calcSeq) resultsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [calcSeq]);

  // Refit on resize: the line chart to the new width, the table to the number of columns that fit.
  useLayoutEffect(() => {
    const host = chartHostRef.current;
    if (!host) return undefined;
    const observer = new ResizeObserver(() => setHostWidth(host.clientWidth));
    observer.observe(host);
    setHostWidth(host.clientWidth);
    return () => observer.disconnect();
  }, []);

  const onEnter = (event) => event.key === 'Enter' && calculate();
  const total = Number(premium) > 0 && Number(contracts) > 0 ? formatPrice(Number(premium) * Number(contracts) * CONTRACT_SIZE) : '—';
  const position = calc ? { ...calc.position, vol: Math.max(0.001, calc.position.vol * (1 + ivShift / 100)) } : null;
  const ivNote = ivShift ? ` (${ivShift > 0 ? '+' : ''}${ivShift}% applied)` : '';

  return (
    <>
      <div className="opt-page">
        <header className="opt-page__head">
          <h1 className="opt-page__title">Options calculator</h1>
          <p className="opt-hint">Estimate how an option position performs across stock prices and dates.</p>
        </header>
        <div className="opt-grid">
          <section className="opt-card opt-form" aria-label="Position">
            <h2 className="opt-card__title">Underlying stock</h2>
            <Row label="Symbol">
              <div className="opt-symbol">
                <div className="opt-symbol__field">
                  <input
                    className="opt-input opt-input--symbol"
                    type="text"
                    value={symbolText}
                    placeholder="e.g. AAPL"
                    autoComplete="off"
                    spellCheck="false"
                    aria-label="Symbol"
                    onChange={(e) => {
                      setSymbolText(e.target.value);
                      const query = e.target.value.trim();
                      setSuggestions(query ? searchTickers(query, 6) : []);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        setSuggestions([]);
                        getPrice();
                      } else if (event.key === 'Escape') {
                        setSuggestions([]);
                      }
                    }}
                    onBlur={() => window.setTimeout(() => setSuggestions([]), 120)}
                  />
                  <ul className="opt-suggest" role="listbox" hidden={suggestions.length === 0}>
                    {suggestions.map((result) => (
                      <li
                        key={result.symbol}
                        className="opt-suggest__item"
                        role="option"
                        aria-selected="false"
                        onPointerDown={(event) => {
                          event.preventDefault();
                          setSymbolText(result.symbol);
                          setSuggestions([]);
                          getPrice(result.symbol);
                        }}
                      >
                        <span className="opt-suggest__symbol">{result.symbol}</span>
                        <span className="opt-suggest__name">{result.name}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <button className="opt-btn opt-btn--secondary" type="button" disabled={!serverCaps.market || loadingPrice} onClick={() => getPrice()}>
                  Get price
                </button>
              </div>
            </Row>
            <Row label="Current price">
              <div className="opt-inline">
                <Money>
                  <NumberInput label="Current price" step="0.01" min="0" value={spot} onChange={setSpot} onKeyDown={onEnter} />
                </Money>
                <span className={`opt-hint ${quoteInfo.tone}`.trim()}>{quoteInfo.text}</span>
              </div>
            </Row>
            {!serverCaps.market ? <p className="opt-error">Option chains need the StoinksView server. Start it with "npm start" and reload.</p> : null}

            <h2 className="opt-card__title">Option</h2>
            <Row label="Buy or write">
              <div className="opt-seg" role="group" aria-label="Buy or write">
                {['buy', 'write'].map((s) => (
                  <button key={s} className={`opt-seg__btn${side === s ? ' is-active' : ''}`} type="button" aria-pressed={side === s} onClick={() => setSide(s)}>
                    {s === 'buy' ? 'Buy' : 'Write'}
                  </button>
                ))}
              </div>
            </Row>
            <Row label="Option">
              <div className="opt-inline">
                <span className={`opt-option-label${pick ? '' : ' is-empty'}`}>{pick ? optionLabel : 'None selected'}</span>
                <button className="opt-btn opt-btn--secondary" type="button" disabled={!selectable} onClick={() => chain && setChainOpen(true)}>
                  Select
                </button>
              </div>
            </Row>
            <Row label="Price per option">
              <Money>
                <NumberInput label="Price per option" step="0.01" min="0" value={premium} onChange={setPremium} onKeyDown={onEnter} />
              </Money>
            </Row>
            <Row label="Contracts">
              <div className="opt-inline">
                <NumberInput label="Contracts" step="1" min="1" value={contracts} onChange={setContracts} onKeyDown={onEnter} inputRef={contractsRef} />
                <span className="opt-hint">{`× ${CONTRACT_SIZE} shares`}</span>
              </div>
            </Row>
            <div className="opt-row">
              <span className="opt-label">{side === 'buy' ? 'Total cost' : 'Total credit'}</span>
              <span className="opt-total">{total}</span>
            </div>

            <h2 className="opt-card__title">Projection</h2>
            <Row label="Stock price range">
              <div className="opt-inline">
                <Money>
                  <NumberInput label="Lowest stock price" step="0.01" min="0" value={low} onChange={setLow} onKeyDown={onEnter} />
                </Money>
                <span className="opt-hint">to</span>
                <Money>
                  <NumberInput label="Highest stock price" step="0.01" min="0" value={high} onChange={setHigh} onKeyDown={onEnter} />
                </Money>
              </div>
            </Row>
            <p className="opt-error" role="alert" hidden={!error}>
              {error}
            </p>
            <button className="opt-btn opt-btn--primary" type="button" onClick={calculate}>
              Calculate
            </button>
          </section>

          <Summary calc={calc} position={position} />
        </div>

        <section className="opt-card opt-results" hidden={!calc} aria-label="Projected returns" ref={resultsRef}>
          <div className="opt-toolbar">
            <h2 className="opt-card__title">Projected returns</h2>
            <div className="opt-toolbar__controls">
              <label className="opt-control">
                <span>IV change</span>
                <select className="opt-select" aria-label="Implied volatility change" value={String(ivShift)} onChange={(e) => setIvShift(Number(e.target.value))}>
                  {IV_SHIFTS.map((shift) => (
                    <option key={shift} value={String(shift)}>
                      {shift === 0 ? '±0%' : `${shift > 0 ? '+' : ''}${shift}%`}
                    </option>
                  ))}
                </select>
              </label>
              <div className="opt-control">
                <span>Chart style</span>
                <div className="opt-seg opt-seg--small">
                  {['table', 'line'].map((s) => (
                    <button
                      key={s}
                      className={`opt-seg__btn${style === s ? ' is-active' : ''}`}
                      type="button"
                      onClick={() => {
                        setStyle(s);
                        save({ style: s });
                      }}
                    >
                      {s === 'table' ? 'Table' : 'Line'}
                    </button>
                  ))}
                </div>
              </div>
              <label className="opt-control">
                <span>Chart values</span>
                <select
                  className="opt-select"
                  aria-label="Chart values"
                  value={valueMode}
                  disabled={style === 'line'}
                  onChange={(e) => {
                    setValueMode(e.target.value);
                    save({ valueMode: e.target.value });
                  }}
                >
                  {VALUE_MODES.map((mode) => (
                    <option key={mode.id} value={mode.id}>
                      {mode.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          </div>
          <div className="opt-chart" ref={chartHostRef}>
            {calc && position ? (
              style === 'table' ? (
                <Heatmap calc={calc} position={position} valueMode={valueMode} width={hostWidth || 800} />
              ) : (
                <LineChart calc={calc} position={position} width={Math.max(320, hostWidth || 800)} />
              )
            ) : null}
          </div>
          <p className="opt-footnote">
            {position
              ? `Black-Scholes estimates using ${(position.vol * 100).toFixed(1)}% implied volatility${ivNote} and a ${(RISK_FREE_RATE * 100).toFixed(0)}% risk-free rate. ` +
                'Assumes European exercise and no dividends; actual prices will differ.'
              : ''}
          </p>
        </section>
      </div>
      <OptionChainPanel
        open={chainOpen}
        symbol={chain?.symbol ?? ''}
        initialExpiration={pick?.expiration ?? null}
        onPick={applyPick}
        onClose={() => setChainOpen(false)}
      />
    </>
  );
}

// ---- building blocks ------------------------------------------------------------------------

/** A label + control row. */
function Row({ label, children }) {
  return (
    <div className="opt-row">
      <span className="opt-label">{label}</span>
      {children}
    </div>
  );
}

/** Wrap an input with a "$" prefix. */
function Money({ children }) {
  return (
    <span className="opt-money">
      <span className="opt-money__sign" aria-hidden="true">
        $
      </span>
      {children}
    </span>
  );
}

/**
 * @param {{ label: string, value: string, onChange: (value: string) => void, onKeyDown?: (event: import('react').KeyboardEvent) => void, step: string, min: string, inputRef?: import('react').Ref<HTMLInputElement> }} props
 */
function NumberInput({ label, value, onChange, onKeyDown, step, min, inputRef }) {
  return (
    <input
      className="opt-input"
      type="number"
      inputMode="decimal"
      aria-label={label}
      step={step}
      min={min}
      value={value}
      ref={inputRef}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
}

/**
 * "Estimated returns" card.
 * @param {{ calc: Calc | null, position: Position | null }} props
 */
function Summary({ calc, position }) {
  if (!calc || !position) {
    return (
      <section className="opt-card opt-summary" aria-label="Estimated returns">
        <h2 className="opt-card__title">Estimated returns</h2>
        <p className="opt-hint">Pick an option, enter contracts and a price range, then Calculate.</p>
      </section>
    );
  }
  const s = summarizePosition(position, calc.asOf);
  const money = (value) => (value === Infinity ? 'Unlimited' : formatPrice(value));
  const days = Math.max(0, Math.ceil((position.expiryMs - calc.asOf) / 86_400_000));
  const label = `${position.side === 'buy' ? 'Long' : 'Short'} ${position.type} · ${calc.label}`;
  const stat = (name, value, tone = '') => (
    <div className="opt-stat" key={name}>
      <dt>{name}</dt>
      <dd className={tone || undefined}>{value}</dd>
    </div>
  );
  return (
    <section className="opt-card opt-summary" aria-label="Estimated returns">
      <h2 className="opt-card__title">Estimated returns</h2>
      <p className="opt-hint">{`${calc.symbol} ${label}`}</p>
      <p className="opt-hint">{`As of ${FULL_DATE.format(calc.asOf)} (${calc.symbol} ${formatPrice(position.spot)})`}</p>
      <dl className="opt-stats">
        {stat(position.side === 'buy' ? 'Entry cost' : 'Entry credit', formatPrice(s.cost))}
        {stat('Maximum risk', money(s.maxRisk), 'is-down')}
        {stat('Maximum return', money(s.maxReturn), 'is-up')}
        {stat('Breakeven at expiry', formatPrice(s.breakeven))}
        {stat('Probability of profit', `${Math.round(s.probability * 100)}%`)}
        {stat('Implied volatility', `${(position.vol * 100).toFixed(1)}%`)}
        {stat('Days to expiry', String(days))}
      </dl>
    </section>
  );
}

/**
 * Heatmap: stock prices down the side, dates across the top, P/L as color. Shows as many date
 * columns as fit beside the price and +/-% columns, so the table never scrolls sideways.
 * @param {{ calc: Calc, position: Position, valueMode: string, width: number }} props
 */
function Heatmap({ calc, position, valueMode, width }) {
  const maxColumns = Math.max(2, Math.min(24, Math.floor((width - HEAT_FIXED_PX) / HEAT_COLUMN_PX)));
  const { dates, prices, cells } = buildProjection(position, { low: calc.low, high: calc.high, nowMs: calc.asOf, maxColumns });
  const multiYear = dates[0].year !== dates.at(-1).year;
  const allPl = cells.flat().map((c) => c.pl);
  const maxAbs = Math.max(1, ...allPl.map(Math.abs));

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
  const cellText = (cell) => {
    if (valueMode === 'value') return cell.value >= 100 ? cell.value.toFixed(0) : cell.value.toFixed(2);
    if (valueMode === 'pct') return `${Math.round(cell.pct)}%`;
    return compactSigned(cell.pl);
  };

  return (
    <>
      <div className="opt-heat__scroll">
        <table className="opt-heat">
          <thead>
            <tr>
              <th className="opt-heat__corner" />
              {months.map((m) => (
                <th key={m.key} className="opt-heat__month" colSpan={m.span}>
                  {m.label}
                </th>
              ))}
              <th className="opt-heat__corner" />
            </tr>
            <tr>
              <th className="opt-heat__rowhead" scope="col">
                {calc.symbol}
              </th>
              {dates.map((d, i) => (
                <th key={i} scope="col" className={d.isExpiry ? 'opt-heat__exp' : undefined} title={i === 0 ? 'Now' : dateLabel(d)}>
                  {d.isExpiry ? 'Exp' : String(d.day)}
                </th>
              ))}
              <th scope="col" className="opt-heat__chg">
                +/−%
              </th>
            </tr>
          </thead>
          <tbody>
            {prices.map((row, r) => (
              <tr key={r} className={row.isSpot ? 'is-spot' : undefined}>
                <th scope="row" className="opt-heat__rowhead">
                  {formatPrice(row.price)}
                </th>
                {cells[r].map((cell, c) => {
                  const ratio = Math.min(1, Math.abs(cell.pl) / maxAbs);
                  const neutral = Math.abs(cell.pl) < maxAbs * 0.005;
                  const alpha = neutral ? 0 : 0.12 + 0.78 * Math.sqrt(ratio);
                  const rgb = cell.pl >= 0 ? '0, 200, 5' : '255, 80, 0';
                  const d = dates[c];
                  return (
                    <td
                      key={c}
                      className="opt-heat__cell"
                      style={{ background: neutral ? 'var(--surface-2)' : `rgba(${rgb}, ${alpha.toFixed(3)})` }}
                      title={
                        `${calc.symbol} at ${formatPrice(row.price)} on ${c === 0 ? 'now' : dateLabel(d)}${d.isExpiry ? ' (expiry)' : ''}\n` +
                        `Option value ${formatPrice(cell.value)} · P/L ${formatSignedPrice(cell.pl)} (${formatPercent(cell.pct)})`
                      }
                    >
                      {cellText(cell)}
                    </td>
                  );
                })}
                <td className="opt-heat__chg">{formatPercent(((row.price - position.spot) / position.spot) * 100)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="opt-heat__legend">
        <span className="opt-heat__swatch" style={{ background: 'rgba(255, 80, 0, 0.9)' }} />
        {`Loss (up to ${formatSignedPrice(-Math.max(0, -Math.min(...allPl)))})`}
        <span className="opt-heat__swatch" style={{ background: 'var(--surface-2)' }} />
        Break even
        <span className="opt-heat__swatch" style={{ background: 'rgba(0, 200, 5, 0.9)' }} />
        {`Profit (up to ${formatSignedPrice(Math.max(0, ...allPl))})`}
      </div>
    </>
  );
}

/**
 * Line view: P/L against stock price, one line per date (now → expiry), with a hover readout.
 * @param {{ calc: Calc, position: Position, width: number }} props
 */
function LineChart({ calc, position, width }) {
  const [hover, setHover] = useState(/** @type {number | null} */ (null));
  const svgRef = useRef(null);
  const tipRef = useRef(null);
  const [tipWidth, setTipWidth] = useState(0);
  useLayoutEffect(() => {
    if (hover != null && tipRef.current) setTipWidth(tipRef.current.offsetWidth);
  }, [hover]);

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

  const onMove = (event) => {
    const rect = svgRef.current.getBoundingClientRect();
    const i = Math.round(((event.clientX - rect.left - pad.left) / plotW) * steps);
    if (i >= 0 && i <= steps) setHover(i);
  };
  const hx = hover != null ? sx(xs[hover]) : 0;
  const tipLeft = hx + 14 + 220 > width ? hx - 14 - tipWidth : hx + 14;

  return (
    <>
      <div className="opt-heat__legend">
        {series.map((s) => (
          <span key={s.label} style={{ display: 'contents' }}>
            <span className="opt-lines__key" style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <div className="opt-lines__wrap">
        <svg ref={svgRef} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="opt-lines" role="img" aria-label="Profit and loss by stock price">
          {/* Grid + axes (recessive). */}
          {niceTicks(yMin, yMax, 6).map((tick) => (
            <g key={`y${tick}`}>
              <line x1={pad.left} x2={width - pad.right} y1={sy(tick)} y2={sy(tick)} className={tick === 0 ? 'opt-lines__zero' : 'opt-lines__grid'} />
              <text x={pad.left - 8} y={sy(tick) + 4} className="opt-lines__tick" textAnchor="end">
                {compactSigned(tick)}
              </text>
            </g>
          ))}
          {niceTicks(calc.low, calc.high, Math.max(3, Math.floor(plotW / 90))).map((tick) => (
            <text key={`x${tick}`} x={sx(tick)} y={height - 12} className="opt-lines__tick" textAnchor="middle">
              {formatPrice(tick)}
            </text>
          ))}
          {position.spot >= calc.low && position.spot <= calc.high ? (
            <>
              <line x1={sx(position.spot)} x2={sx(position.spot)} y1={pad.top} y2={pad.top + plotH} className="opt-lines__spot" />
              <text x={sx(position.spot) + 4} y={pad.top + 10} className="opt-lines__tick">
                {`Now ${formatPrice(position.spot)}`}
              </text>
            </>
          ) : null}
          {series.map((s) => (
            <path
              key={s.label}
              d={s.ys.map((y, i) => `${i ? 'L' : 'M'}${sx(xs[i]).toFixed(1)},${sy(y).toFixed(1)}`).join('')}
              fill="none"
              stroke={s.color}
              strokeWidth={2}
              strokeLinejoin="round"
            />
          ))}
          {/* Hover: crosshair + a dot on each line at the pointer's price. */}
          <line x1={hx} x2={hx} y1={pad.top} y2={pad.top + plotH} className="opt-lines__cross" visibility={hover != null ? 'visible' : 'hidden'} />
          {series.map((s) => (
            <circle
              key={s.label}
              r={4}
              cx={hx}
              cy={hover != null ? sy(s.ys[hover]) : 0}
              fill={s.color}
              stroke="var(--surface-1)"
              strokeWidth={2}
              visibility={hover != null ? 'visible' : 'hidden'}
            />
          ))}
          <rect x={pad.left} y={pad.top} width={plotW} height={plotH} fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)} />
        </svg>
        <div className="opt-tip" hidden={hover == null} ref={tipRef} style={{ left: `${tipLeft}px`, top: `${pad.top}px` }}>
          {hover != null ? (
            <>
              <div className="opt-tip__head">{`${calc.symbol} at ${formatPrice(xs[hover])}`}</div>
              {series.map((s) => (
                <div key={s.label} className="opt-tip__row">
                  <span className="opt-tip__key" style={{ background: s.color }} />
                  <span>{s.label}</span>
                  <strong>{formatSignedPrice(s.ys[hover])}</strong>
                </div>
              ))}
            </>
          ) : null}
        </div>
      </div>
    </>
  );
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
