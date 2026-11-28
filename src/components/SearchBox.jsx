import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.jsx';
import { searchTickers } from '../data/tickers.js';
import { useDismiss } from '../app/hooks.js';

/**
 * Navbar ticker search with keyboard navigation. Any ticker-shaped query can be opened directly;
 * when it isn't in the catalog, its company name is looked up (lookupName) and shown once known.
 * The highlighted result is preloaded (onPreview) so opening it is instant.
 * @param {object} props
 * @param {(symbol: string) => void} props.onSelect A result was chosen (click or Enter).
 * @param {(symbol: string) => void} [props.onPreview] A result stayed highlighted or hovered for 250 ms.
 * @param {(symbol: string) => Promise<string | null>} [props.lookupName] Company name for a symbol outside
 *   the catalog; resolves null when the symbol doesn't exist, rejects when it can't be checked.
 */
export function SearchBox({ onSelect, onPreview, lookupName }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  /** Looked-up names by symbol: '' when Yahoo has none, null when the symbol doesn't exist. */
  const names = useRef(/** @type {Map<string, string | null>} */ (new Map()));
  /** Symbols whose lookup failed this time (show "Open this ticker" until the next query). */
  const [unchecked, setUnchecked] = useState(() => new Set());
  const [, setNamesVersion] = useState(0);
  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const previewTimer = useRef(0);
  const lookupTimer = useRef(0);

  // Results: catalog matches, plus an entry for any ticker-shaped text that isn't in it.
  const trimmed = query.trim();
  const results = open && trimmed ? searchTickers(trimmed) : [];
  const typed = trimmed.toUpperCase();
  const typedEntry = open && /^[A-Za-z.\-]{1,6}$/.test(trimmed) && !results.some((r) => r.symbol === typed);
  if (typedEntry) results.push({ symbol: typed, name: typedLabel(typed) });

  /** @param {string} symbol @returns {string} The company name once looked up, otherwise a status. */
  function typedLabel(symbol) {
    if (!lookupName) return 'Open this ticker';
    if (unchecked.has(symbol)) return 'Open this ticker';
    if (!names.current.has(symbol)) return 'Looking up…';
    const name = names.current.get(symbol);
    return name === null ? 'No stock with this ticker' : name || 'Open this ticker';
  }

  // Look up a typed ticker's company name (debounced).
  useEffect(() => {
    window.clearTimeout(lookupTimer.current);
    if (!typedEntry || !lookupName || names.current.has(typed) || unchecked.has(typed)) return undefined;
    lookupTimer.current = window.setTimeout(async () => {
      try {
        const name = await lookupName(typed);
        names.current.set(typed, name === null ? null : name && name !== typed ? name : '');
        setNamesVersion((v) => v + 1);
      } catch {
        // couldn't check (server down, timeout): try again with the next query
        setUnchecked((s) => new Set(s).add(typed));
      }
    }, 200);
    return () => window.clearTimeout(lookupTimer.current);
  }, [typed, typedEntry, lookupName, unchecked]);

  // Preload the highlighted result (debounced so typing doesn't fire a request per keystroke).
  const schedulePreview = (symbol) => {
    window.clearTimeout(previewTimer.current);
    if (!symbol || !onPreview) return;
    previewTimer.current = window.setTimeout(() => onPreview(symbol), 250);
  };
  const highlighted = results[active]?.symbol;
  useEffect(() => {
    schedulePreview(highlighted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlighted]);
  useEffect(() => () => window.clearTimeout(previewTimer.current), []);

  const close = () => {
    window.clearTimeout(previewTimer.current);
    window.clearTimeout(lookupTimer.current);
    setOpen(false);
    setActive(-1);
  };
  useDismiss(rootRef, open, close, { escape: false });

  /** Start a fresh result list for new text. */
  const update = (text) => {
    setQuery(text);
    setOpen(true);
    setUnchecked(new Set());
    setActive(text.trim() ? 0 : -1);
  };

  /** @param {number} index */
  const choose = (index) => {
    const result = results[index];
    if (!result) return;
    setQuery('');
    close();
    inputRef.current?.blur();
    onSelect(result.symbol);
  };

  /** Arrow keys move the highlight, Enter opens it, Esc closes the list. */
  const onKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!results.length) return;
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (a + delta + results.length) % results.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(Math.max(active, 0));
    } else if (event.key === 'Escape') {
      close();
      inputRef.current?.blur();
    }
  };

  return (
    <div className="search" ref={rootRef}>
      <span className="search__icon">
        <Icon name="search" />
      </span>
      <input
        className="search__input"
        type="search"
        placeholder="Search"
        autoComplete="off"
        spellCheck="false"
        aria-label="Search stocks"
        ref={inputRef}
        value={query}
        onChange={(e) => update(e.target.value)}
        onFocus={() => update(query)}
        onKeyDown={onKeyDown}
      />
      <ul className="search__results" role="listbox" hidden={results.length === 0}>
        {results.map((result, index) => (
          <li
            key={result.symbol}
            className={`search__result${index === active ? ' is-active' : ''}`}
            role="option"
            aria-selected={index === active}
            onPointerDown={(event) => {
              event.preventDefault();
              choose(index);
            }}
            onPointerEnter={() => schedulePreview(result.symbol)}
          >
            <span className="search__symbol">{result.symbol}</span>
            <span className="search__name">{result.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
