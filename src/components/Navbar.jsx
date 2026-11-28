import { useRef, useState } from 'react';
import { Icon, Logo } from './Icon.jsx';
import { SearchBox } from './SearchBox.jsx';
import { useLayout, useServices } from '../app/context.js';
import { useDismiss, useEmitterVersion, useStoreValue } from '../app/hooks.js';

/** Market data dropdown options. */
const MODE_LABELS = {
  live: 'Live — Yahoo Finance (real-time)',
  simulated: 'Offline demo (simulated prices)',
};

/** Explanation shown for each real-time feed status. */
const STREAM_NOTES = {
  streaming: 'Real-time price stream connected.',
  polling: 'Streaming is unavailable, so prices refresh every 5 seconds.',
  connecting: 'Connecting to the real-time price stream…',
  idle: 'The real-time stream starts when prices are on screen.',
};

/**
 * Top navigation: logo and ticker search on the left; links, settings menu and the Indicators and
 * Assistant panel toggles on the right. The row is centered at the page's width, so its ends line up
 * with the page content (the title on the left, the Watchlist card on the right).
 */
export function Navbar() {
  const { store, router, marketData } = useServices();
  const { indicatorsOpen, toggleIndicators, assistantOpen, toggleAssistant } = useLayout();
  const route = useStoreValue('route');

  const lookupName = async (symbol) => {
    try {
      return (await marketData.getQuote(symbol, { maxAge: Infinity }))?.name ?? '';
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  };

  return (
    <header className="navbar">
      <div className="navbar__inner">
        <a className="navbar__brand" href="#/" aria-label="StoinksView home">
          <span className="navbar__logo">
            <Logo />
          </span>
          <span className="navbar__wordmark">StoinksView</span>
        </a>
        <div className="navbar__search">
          <SearchBox onSelect={(symbol) => router.toStock(symbol)} onPreview={(symbol) => marketData.warm(symbol, store.get('timeframe'))} lookupName={lookupName} />
        </div>
        <nav className="navbar__links" aria-label="Main">
          <a className={`navbar__link${route?.name === 'home' ? ' is-active' : ''}`} href="#/">
            Analyze
          </a>
          <a className={`navbar__link${route?.name === 'options' ? ' is-active' : ''}`} href="#/options">
            Options
          </a>
          <SettingsMenu />
          <button className={`navbar__ai${indicatorsOpen ? ' is-active' : ''}`} type="button" title="Toggle the indicators panel" onClick={toggleIndicators}>
            <span className="navbar__ai-icon">
              <Icon name="chart" size={16} />
            </span>
            <span className="navbar__ai-label">Indicators</span>
          </button>
          <button className={`navbar__ai${assistantOpen ? ' is-active' : ''}`} type="button" title="Toggle the chart assistant" onClick={toggleAssistant}>
            <span className="navbar__ai-icon">
              <Icon name="sparkle" size={16} />
            </span>
            <span className="navbar__ai-label">Assistant</span>
          </button>
        </nav>
      </div>
    </header>
  );
}

/** "Settings" dropdown: the market data source and a note on its status. */
function SettingsMenu() {
  const { store, marketData, serverCaps } = useServices();
  const mode = useStoreValue('marketDataMode');
  useEmitterVersion(marketData, 'stream-status');
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  useDismiss(rootRef, open, () => setOpen(false));

  let note;
  if (mode === 'simulated') note = 'Showing simulated prices. Switch to Live for real market data.';
  else if (!serverCaps.market) note = 'Real prices need the Node server: run "npm start" in the StoinksView folder, then reload.';
  else note = STREAM_NOTES[marketData.streamStatus] ?? STREAM_NOTES.idle;

  return (
    <div className="navbar__settings" ref={rootRef}>
      <button className="navbar__link" type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Settings
      </button>
      <div className="settings-menu" role="dialog" aria-label="Settings" hidden={!open}>
        {open ? (
          <>
            <label className="settings-menu__field">
              <span>Market data</span>
              <select className="input input--sm" value={mode} onChange={(e) => store.set({ marketDataMode: e.target.value })}>
                {Object.entries(MODE_LABELS).map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <p className="settings-menu__note">{note}</p>
          </>
        ) : null}
      </div>
    </div>
  );
}
