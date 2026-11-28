/**
 * Composition root: creates the services, wires them together and renders the React app.
 * Nothing else in the app constructs shared services, so dependencies stay explicit; components
 * get them from {@link ServicesContext}.
 */
import { createRoot } from 'react-dom/client';
import {
  CHART_TYPES,
  DEFAULT_CHART_OPTIONS,
  DEFAULT_MARKET_DATA_MODE,
  DEFAULT_TIMEFRAME,
  HOME_SYMBOL,
  HOME_SYMBOLS,
  INDICATOR_IDS,
  MARKET_DATA_MODES,
  TIMEFRAME_IDS,
} from './config.js';
import { Store } from './core/Store.js';
import { Router } from './core/Router.js';
import { loadJSON, removeKey, saveJSON } from './utils/storage.js';
import { getServerCapabilities } from './services/serverInfo.js';
import { MarketDataService } from './services/marketData/MarketDataService.js';
import { WatchlistService } from './services/WatchlistService.js';
import { ChartController } from './chart/ChartController.js';
import { ToolRegistry } from './ai/tools/ToolRegistry.js';
import { registerChartTools } from './ai/tools/chartTools.js';
import { AISettings } from './ai/aiSettings.js';
import { ChatSession } from './ai/ChatSession.js';
import { createProvider } from './ai/providers/providerRegistry.js';
import { ServicesContext } from './app/context.js';
import { App } from './app/App.jsx';

import './styles/theme.css';
import './styles/base.css';
import './styles/navbar.css';
import './styles/pages.css';
import './styles/chart.css';
import './styles/sidebar.css';
import './styles/options.css';

/**
 * Shape of the app store's state.
 * @typedef {object} AppState
 * @property {import('./core/Router.js').Route} route Current page.
 * @property {string} timeframe Selected timeframe id.
 * @property {import('./config.js').ChartType} chartType
 * @property {import('./config.js').ChartOptions} chartOptions
 * @property {Record<string, import('./chart/overlays.js').OverlaySpec[]>} overlays Overlays per symbol.
 * @property {string[]} indicators Ids of the chart indicators switched on in the Indicators panel.
 * @property {Record<string, { period?: string }>} indicatorSettings Per-indicator options, e.g. the standard deviation channel's period.
 * @property {import('./config.js').MarketDataMode} marketDataMode Real or simulated prices.
 * @property {string} homeSymbol Ticker on the home page chart (one of HOME_SYMBOLS).
 */

/** Indicator ids renamed since older versions, old → new. */
const RENAMED_INDICATORS = { 'global-m2-12w': 'global-m2' };

/** State keys saved to localStorage (`stoinks:app-state`) whenever they change. */
const PERSISTED_KEYS = ['timeframe', 'chartType', 'chartOptions', 'overlays', 'indicators', 'indicatorSettings', 'marketDataMode', 'homeSymbol'];

/**
 * Saved state, validated, with defaults for anything missing or unknown. The route always starts
 * at home; the router then applies the URL.
 * @returns {AppState}
 */
function loadInitialState() {
  const saved = loadJSON('app-state', {}) ?? {};
  return {
    route: { name: 'home' },
    timeframe: TIMEFRAME_IDS.includes(saved.timeframe) ? saved.timeframe : DEFAULT_TIMEFRAME,
    chartType: CHART_TYPES.includes(saved.chartType) ? saved.chartType : 'line',
    chartOptions: { ...DEFAULT_CHART_OPTIONS, ...(saved.chartOptions ?? {}) },
    overlays: saved.overlays && typeof saved.overlays === 'object' ? saved.overlays : {},
    indicators: Array.isArray(saved.indicators)
      ? [...new Set(saved.indicators.map((id) => RENAMED_INDICATORS[id] ?? id))].filter((id) => INDICATOR_IDS.includes(id))
      : [],
    indicatorSettings: saved.indicatorSettings && typeof saved.indicatorSettings === 'object' ? saved.indicatorSettings : {},
    // Older versions had an "auto" mode that silently fell back to simulated prices; it's now "live".
    marketDataMode: MARKET_DATA_MODES.includes(saved.marketDataMode) ? saved.marketDataMode : DEFAULT_MARKET_DATA_MODE,
    homeSymbol: HOME_SYMBOLS.includes(saved.homeSymbol) ? saved.homeSymbol : HOME_SYMBOL,
  };
}

/**
 * Probe the server, build every service, start routing and render the app.
 * @returns {Promise<void>}
 */
async function bootstrap() {
  const store = new Store(loadInitialState());
  store.on('change', (state, changed) => {
    if (changed.some((key) => PERSISTED_KEYS.includes(key))) {
      saveJSON('app-state', Object.fromEntries(PERSISTED_KEYS.map((key) => [key, state[key]])));
    }
  });

  const serverCaps = await getServerCapabilities();
  const marketData = new MarketDataService({ mode: store.get('marketDataMode'), serverCaps });
  store.watch('marketDataMode', (mode) => marketData.setMode(mode));
  removeKey('portfolio'); // saved by the paper-trading feature, which was removed
  const watchlist = new WatchlistService();
  const router = new Router(store);
  const controller = new ChartController({ store, marketData, router });

  // AI assistant: tools → session (agent loop) → sidebar (view).
  const tools = new ToolRegistry();
  registerChartTools(tools, controller);
  const aiSettings = new AISettings();
  const session = new ChatSession({
    tools,
    controller,
    getSettings: () => aiSettings.get(),
    createProvider: (settings) => createProvider(settings, { serverCaps }),
  });

  router.start();

  /** @type {import('./app/context.js').Services} */
  const services = { store, router, marketData, watchlist, controller, tools, session, aiSettings, serverCaps };
  createRoot(document.getElementById('root')).render(
    <ServicesContext.Provider value={services}>
      <App />
    </ServicesContext.Provider>,
  );

  // Handy for debugging from the browser console.
  window.stoinks = { store, marketData, watchlist, controller, tools, session, aiSettings };
}

bootstrap().catch((error) => {
  console.error(error);
  window.reportFatalError?.(error);
});
