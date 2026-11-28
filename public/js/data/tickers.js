import { hashString } from '../utils/random.js';

/**
 * Static ticker catalog: display names, company profile text and the parameters the price
 * simulator uses (basePrice, dailyVol, avgVolume). Live data, when available, overrides prices.
 */

/**
 * Catalog entry for one symbol.
 * @typedef {object} TickerInfo
 * @property {string} name Short display name, e.g. "Apple".
 * @property {string} legalName Full company name, e.g. "Apple Inc.".
 * @property {'stock' | 'etf'} kind Instrument type.
 * @property {string | null} sector
 * @property {string | null} headquarters
 * @property {number | null} founded Year founded.
 * @property {number} basePrice Simulator: price the previous session closes at.
 * @property {number} dailyVol Simulator: daily volatility (standard deviation of log returns).
 * @property {number} [dailyDrift] Simulator: mean daily log return (default 0.0003).
 * @property {number} avgVolume Simulator: average daily volume in shares.
 * @property {string | null} description About text for the stock page.
 */

/**
 * A catalog entry plus its symbol, as returned by {@link getTicker}. `unknown` is true for symbols
 * that aren't in the catalog.
 * @typedef {TickerInfo & { symbol: string, unknown?: boolean }} TickerProfile
 */

/** @type {Record<string, TickerInfo>} */
export const TICKERS = {
  AAPL: {
    name: 'Apple',
    legalName: 'Apple Inc.',
    kind: 'stock',
    sector: 'Technology',
    headquarters: 'Cupertino, California',
    founded: 1976,
    basePrice: 232,
    dailyVol: 0.016,
    avgVolume: 55e6,
    description:
      'Apple designs, manufactures and markets smartphones, personal computers, tablets, wearables and accessories, and sells related services such as the App Store, iCloud, Apple Music and Apple Pay.',
  },
  MSFT: {
    name: 'Microsoft',
    legalName: 'Microsoft Corporation',
    kind: 'stock',
    sector: 'Technology',
    headquarters: 'Redmond, Washington',
    founded: 1975,
    basePrice: 470,
    dailyVol: 0.014,
    avgVolume: 22e6,
    description:
      'Microsoft develops and licenses software, services, devices and cloud solutions, including Windows, Microsoft 365, Azure, LinkedIn, GitHub and Xbox.',
  },
  NVDA: {
    name: 'NVIDIA',
    legalName: 'NVIDIA Corporation',
    kind: 'stock',
    sector: 'Semiconductors',
    headquarters: 'Santa Clara, California',
    founded: 1993,
    basePrice: 180,
    dailyVol: 0.03,
    avgVolume: 220e6,
    description:
      'NVIDIA designs graphics processors and accelerated-computing platforms used for gaming, professional visualization, data centers and AI, along with the CUDA software ecosystem.',
  },
  TSLA: {
    name: 'Tesla',
    legalName: 'Tesla, Inc.',
    kind: 'stock',
    sector: 'Automotive',
    headquarters: 'Austin, Texas',
    founded: 2003,
    basePrice: 410,
    dailyVol: 0.035,
    avgVolume: 95e6,
    description:
      'Tesla designs, manufactures and sells electric vehicles and energy generation and storage systems, and develops autonomous-driving software.',
  },
  AMZN: {
    name: 'Amazon',
    legalName: 'Amazon.com, Inc.',
    kind: 'stock',
    sector: 'Consumer Cyclical',
    headquarters: 'Seattle, Washington',
    founded: 1994,
    basePrice: 225,
    dailyVol: 0.019,
    avgVolume: 45e6,
    description:
      'Amazon runs one of the largest online retail marketplaces and, through Amazon Web Services (AWS), a leading cloud computing platform. It also offers Prime, advertising and consumer devices.',
  },
  GOOGL: {
    name: 'Alphabet Class A',
    legalName: 'Alphabet Inc.',
    kind: 'stock',
    sector: 'Communication Services',
    headquarters: 'Mountain View, California',
    founded: 1998,
    basePrice: 250,
    dailyVol: 0.018,
    avgVolume: 30e6,
    description:
      'Alphabet is the parent company of Google, whose businesses include Search, YouTube, Android, Chrome, Google Cloud and advertising, plus other ventures such as Waymo.',
  },
  META: {
    name: 'Meta Platforms',
    legalName: 'Meta Platforms, Inc.',
    kind: 'stock',
    sector: 'Communication Services',
    headquarters: 'Menlo Park, California',
    founded: 2004,
    basePrice: 650,
    dailyVol: 0.022,
    avgVolume: 15e6,
    description:
      'Meta builds technologies that help people connect, including Facebook, Instagram, WhatsApp and Messenger, and invests in AI and virtual/augmented reality through Reality Labs.',
  },
  NFLX: {
    name: 'Netflix',
    legalName: 'Netflix, Inc.',
    kind: 'stock',
    sector: 'Communication Services',
    headquarters: 'Los Gatos, California',
    founded: 1997,
    basePrice: 110,
    dailyVol: 0.022,
    avgVolume: 40e6,
    description:
      'Netflix is a subscription streaming service offering TV series, films and games across a wide range of genres and languages, with members in over 190 countries.',
  },
  AMD: {
    name: 'AMD',
    legalName: 'Advanced Micro Devices, Inc.',
    kind: 'stock',
    sector: 'Semiconductors',
    headquarters: 'Santa Clara, California',
    founded: 1969,
    basePrice: 210,
    dailyVol: 0.03,
    avgVolume: 45e6,
    description:
      'AMD designs CPUs, GPUs, adaptive SoCs and data-center accelerators for PCs, game consoles, embedded systems and servers.',
  },
  DIS: {
    name: 'Disney',
    legalName: 'The Walt Disney Company',
    kind: 'stock',
    sector: 'Communication Services',
    headquarters: 'Burbank, California',
    founded: 1923,
    basePrice: 112,
    dailyVol: 0.015,
    avgVolume: 9e6,
    description:
      'Disney is a global entertainment company spanning film and television studios, streaming (Disney+ and Hulu), theme parks and resorts, and consumer products.',
  },
  KO: {
    name: 'Coca-Cola',
    legalName: 'The Coca-Cola Company',
    kind: 'stock',
    sector: 'Consumer Defensive',
    headquarters: 'Atlanta, Georgia',
    founded: 1892,
    basePrice: 70,
    dailyVol: 0.009,
    avgVolume: 14e6,
    description:
      'Coca-Cola makes and markets nonalcoholic beverages, including sparkling soft drinks, water, sports drinks, juices, teas and coffees.',
  },
  SPY: {
    name: 'SPDR S&P 500 ETF',
    legalName: 'SPDR S&P 500 ETF Trust',
    kind: 'etf',
    sector: 'ETF',
    headquarters: null,
    founded: 1993,
    basePrice: 665,
    dailyVol: 0.009,
    avgVolume: 70e6,
    description: 'SPDR S&P 500 ETF Trust seeks to track the S&P 500 index, which covers 500 large-cap U.S. companies.',
  },
  QQQ: {
    name: 'Invesco QQQ',
    legalName: 'Invesco QQQ Trust',
    kind: 'etf',
    sector: 'ETF',
    headquarters: null,
    founded: 1999,
    basePrice: 600,
    dailyVol: 0.012,
    avgVolume: 40e6,
    description: 'Invesco QQQ Trust tracks the Nasdaq-100 index of the largest non-financial companies listed on the Nasdaq.',
  },
};

/** Every catalog symbol. */
export const TICKER_SYMBOLS = Object.keys(TICKERS);

/**
 * Catalog entry for a symbol, or a generic profile for symbols we don't know about (with
 * simulator parameters derived from a hash of the symbol, so they're stable).
 * @param {string} symbol Ticker symbol (any case).
 * @returns {TickerProfile}
 */
export function getTicker(symbol) {
  const key = String(symbol).toUpperCase();
  const known = TICKERS[key];
  if (known) return { symbol: key, ...known };
  const hash = hashString(key);
  return {
    symbol: key,
    name: key,
    legalName: key,
    kind: 'stock',
    sector: null,
    headquarters: null,
    founded: null,
    basePrice: 15 + (hash % 28500) / 100,
    dailyVol: 0.018 + ((hash >>> 8) % 20) / 1000,
    avgVolume: 2e6 + ((hash >>> 4) % 40) * 1e6,
    description: null,
    unknown: true,
  };
}

/**
 * Rank catalog entries against a free-text query (symbol prefix first, then name matches).
 * @param {string} query Case-insensitive text.
 * @param {number} [limit=8] Maximum number of results.
 * @returns {{ symbol: string, name: string }[]} Best matches first; empty for a blank query.
 */
export function searchTickers(query, limit = 8) {
  const q = String(query).trim().toLowerCase();
  if (!q) return [];
  const scored = [];
  for (const [symbol, info] of Object.entries(TICKERS)) {
    const sym = symbol.toLowerCase();
    const name = `${info.name} ${info.legalName}`.toLowerCase();
    let score = -1;
    if (sym === q) score = 0;
    else if (sym.startsWith(q)) score = 1;
    else if (name.startsWith(q)) score = 2;
    else if (name.includes(q)) score = 3;
    else if (sym.includes(q)) score = 4;
    if (score >= 0) scored.push({ score, symbol, name: info.name });
  }
  scored.sort((a, b) => a.score - b.score || a.symbol.localeCompare(b.symbol));
  return scored.slice(0, limit).map(({ symbol, name }) => ({ symbol, name }));
}
