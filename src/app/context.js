import { createContext, useContext } from 'react';

/**
 * Shared services, built once in main.jsx.
 * @typedef {object} Services
 * @property {import('../core/Store.js').Store} store
 * @property {import('../core/Router.js').Router} router
 * @property {import('../services/marketData/MarketDataService.js').MarketDataService} marketData
 * @property {import('../services/WatchlistService.js').WatchlistService} watchlist
 * @property {import('../chart/ChartController.js').ChartController} controller
 * @property {import('../ai/tools/ToolRegistry.js').ToolRegistry} tools
 * @property {import('../ai/ChatSession.js').ChatSession} session
 * @property {import('../ai/aiSettings.js').AISettings} aiSettings
 * @property {import('../services/serverInfo.js').ServerCapabilities} serverCaps
 */

/** @type {import('react').Context<Services | null>} */
export const ServicesContext = createContext(null);

/** @returns {Services} */
export function useServices() {
  const services = useContext(ServicesContext);
  if (!services) throw new Error('useServices() needs a ServicesContext provider.');
  return services;
}

/**
 * App shell layout state: the two side panels and the element the fullscreen chart mounts in.
 * @typedef {object} Layout
 * @property {boolean} indicatorsOpen
 * @property {() => void} toggleIndicators
 * @property {(open: boolean) => void} setIndicatorsOpen
 * @property {boolean} assistantOpen
 * @property {() => void} toggleAssistant
 * @property {(open: boolean) => void} setAssistantOpen
 * @property {HTMLElement | null} shell The `.app` element.
 * @property {HTMLElement | null} pageRoot The scrolling page area.
 */

/** @type {import('react').Context<Layout | null>} */
export const LayoutContext = createContext(null);

/** @returns {Layout} */
export function useLayout() {
  const layout = useContext(LayoutContext);
  if (!layout) throw new Error('useLayout() needs a LayoutContext provider.');
  return layout;
}
