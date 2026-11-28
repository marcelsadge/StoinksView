import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { loadJSON, saveJSON } from '../utils/storage.js';
import { LayoutContext, useServices } from './context.js';
import { useStoreValue } from './hooks.js';
import { Navbar } from '../components/Navbar.jsx';
import { IndicatorsSidebar } from '../components/IndicatorsSidebar.jsx';
import { AISidebar, loadAssistantOpen } from '../components/assistant/AISidebar.jsx';
import { HomePage } from '../pages/HomePage.jsx';
import { StockPage } from '../pages/StockPage.jsx';
import { OptionsPage } from '../pages/OptionsPage.jsx';

const INDICATORS_STORAGE_KEY = 'indicators-sidebar';

/**
 * App shell: [ indicators panel ] [ navbar + scrolling page ] [ assistant panel ]. Shows one page
 * per route (#/, #/stocks/:symbol, #/options); a page is re-created when the route's page or symbol
 * changes, or when the market data source switches, so it starts clean.
 */
export function App() {
  const { marketData } = useServices();
  const route = useStoreValue('route');
  const [shell, setShell] = useState(/** @type {HTMLElement | null} */ (null));
  const [pageRoot, setPageRoot] = useState(/** @type {HTMLElement | null} */ (null));

  const [indicatorsOpen, setIndicatorsOpen] = useState(() => loadJSON(INDICATORS_STORAGE_KEY, {})?.open === true);
  useEffect(() => saveJSON(INDICATORS_STORAGE_KEY, { open: indicatorsOpen }), [indicatorsOpen]);
  const [assistantOpen, setAssistantOpen] = useState(loadAssistantOpen);
  const toggleIndicators = useCallback(() => setIndicatorsOpen((open) => !open), []);
  const toggleAssistant = useCallback(() => setAssistantOpen((open) => !open), []);

  // Switching between real and simulated prices reloads the page.
  const [dataVersion, setDataVersion] = useState(0);
  useEffect(() => marketData.on('mode', () => setDataVersion((v) => v + 1)), [marketData]);

  const pageKey = `${route.name === 'stock' ? `stock:${route.symbol}` : route.name}#${dataVersion}`;
  useLayoutEffect(() => {
    if (pageRoot) pageRoot.scrollTop = 0;
  }, [pageKey, pageRoot]);

  const layout = useMemo(
    () => ({ indicatorsOpen, toggleIndicators, setIndicatorsOpen, assistantOpen, toggleAssistant, setAssistantOpen, shell, pageRoot }),
    [indicatorsOpen, toggleIndicators, assistantOpen, toggleAssistant, shell, pageRoot],
  );

  let page;
  if (route.name === 'stock') page = <StockPage key={pageKey} symbol={route.symbol} />;
  else if (route.name === 'options') page = <OptionsPage key={pageKey} />;
  else page = <HomePage key={pageKey} />;

  return (
    <LayoutContext.Provider value={layout}>
      <div className="app" ref={setShell}>
        <IndicatorsSidebar />
        <div className="app__main">
          <Navbar />
          <main className="page-scroll" id="page-root" ref={setPageRoot}>
            {page}
          </main>
        </div>
        <AISidebar />
      </div>
    </LayoutContext.Provider>
  );
}
