# StoinksView

A Robinhood-style stock site (dark mode) with a VS Code / Claude Code-style assistant panel on the right. The assistant drives the chart through tool calls: indicators, support/resistance lines, markers, highlighted ranges, trend lines, projections, timeframe and chart type. It is built for a **local model** (e.g. Kimi) and ships with an offline demo model so it works before a model is connected.

React 19 front end built with Vite; the Node server has no dependencies.

## Run it

Requires **Node 20.19+** (real stock prices come through the local server).

```powershell
winget install OpenJS.NodeJS.LTS   # if Node isn't installed yet (open a new terminal afterwards)
npm install                        # once
npm start                          # build, then serve → http://localhost:3000
npm run dev                        # development: same server, Vite middleware with hot reload
```

| Script | What it does |
| --- | --- |
| `npm start` | `vite build` into `dist/`, then serves it with the API |
| `npm run dev` | Serves `src/` through Vite's dev middleware (hot reload) with the same `/api/*` routes, on one port |
| `npm run build` | Build only |
| `npm run serve` | Serve an existing `dist/` build without rebuilding |

Use `$env:PORT=3001; npm start` to change the port.

If PowerShell says `npm.ps1 cannot be loaded because running scripts is disabled`, run `npm.cmd start` instead. To make plain `npm` work in PowerShell, allow local scripts once with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

`scripts\serve.ps1` is a Node-free static server for the built `dist/` folder, for poking at the UI only: without the Node server the app shows a "start the server" message instead of prices (or you can pick the offline demo in the Settings menu).

## Real-time prices

Prices are real market data from Yahoo Finance's public, keyless endpoints (the same ones open-source libraries like yfinance use). Nothing is simulated unless you explicitly pick **Offline demo** in the Settings menu.

| Data | Path | Why it's fast |
| --- | --- | --- |
| Live ticks | Browser ↔ Yahoo streamer WebSocket (`wss://streamer.finance.yahoo.com`), protobuf decoded in `yahooStreamDecoder.js` | Pushed as trades happen, no polling. Falls back to 5 s polling through the server if the socket fails. |
| Chart bars | `GET /api/market/chart/:symbol` → Yahoo `v8/finance/chart` | Server shares identical in-flight requests and caches with stale-while-revalidate; the browser caches too, cancels superseded requests, and prefetches 1W/1M/3M/1Y plus whatever range or ticker you hover. |
| Quotes + sparklines | `GET /api/market/quotes?symbols=…` → Yahoo `v7/finance/spark` (20 symbols per upstream call, in parallel) | `QuoteBatcher` merges every quote request made in the same moment into one HTTP call, so a whole watchlist loads in one round trip. |
| Treasury yields + US rate | `US02Y`, `US05Y`, `US10Y`, `US30Y`, `USINTR` go through the same chart/quotes routes, but the server loads them from TradingView (`TVC:*`, `ECONOMICS:USINTR`) | Same response shape as Yahoo symbols, cached the same way; values are in percent (shown as `4.936%`). No real-time ticks, so they refresh with the regular polling. |
| Bitcoin | `BTCUSD` goes through the same chart/quotes routes; the server loads it from TradingView (`COINBASE:BTCUSD`) | Priced in US dollars and trading 24/7, so 1D is the last 24 hours and 1W the last 5 × 24 hours. Polled like the rates. The home page chart has a **SPY / BTCUSD** toggle next to its title. |
| Global M2 indicator | `GET /api/macro/global-m2` → TradingView `ECONOMICS:*M2` series over its chart WebSocket, converted to USD with Yahoo daily FX (`EURUSD=X`, …) | 18 series load over one socket; the daily total is cached for 1 h on the server and in the browser. Needs Node 22+ (built-in WebSocket). |

The chart only renders once real data has arrived. Until then it shows a skeleton; switching ranges keeps the old chart dimmed under a progress bar; failures show an error with **Retry** (or a "start the server" message). Ticks update the price, the newest bar, stats and the moving averages in place; pre-market and after-hours prices appear on a second line. Yahoo's endpoints are unofficial, so they can be rate-limited or change without notice.

The button at the top right of a stock chart opens it full screen with price and time axes. Scroll to zoom, drag to pan, drag the price axis to stretch the price range and drag the time axis to stretch time. Double-click an axis (or **Auto** / reset) to fit again. While **Auto** is on, the price range and rescaled indicators such as Global M2 fit the bars in view. Esc closes it.

## Connect a local model (e.g. Kimi)

1. Start your model server. Anything with an OpenAI-compatible `/v1/chat/completions` endpoint works: Ollama, LM Studio, llama.cpp `llama-server`, vLLM, SGLang.
2. In the assistant panel, open **Settings** (sliders icon) → Provider: **Local model (OpenAI-compatible API)**.
3. Pick a server preset (or enter the base URL), set the **Model** id your server uses, and click **Test connection**.

| Setting | Notes |
| --- | --- |
| Tool calling | **Native** sends OpenAI `tools`. Use **Prompt-based** if the model or server ignores them; the model then writes `<tool_call>{…}</tool_call>` blocks. Kimi's raw `<\|tool_call_begin\|>` format and `<think>` reasoning are also parsed. |
| Route through StoinksView server | With `npm start`, requests go via `/api/llm/*`, so your model server needs no CORS setup. |
| Chart changes | *Apply automatically*, or *Ask before each change* (Apply/Reject on every edit, like Claude Code's edit approval). |

Settings live in the browser's localStorage.

## What the assistant can do

`get_chart_state`, `get_price_data`, `set_symbol`, `set_timeframe`, `set_chart_type`, `set_chart_options`, `add_indicator` (SMA, EMA, Bollinger, VWAP, linear regression), `add_price_line`, `highlight_price_range`, `highlight_time_range`, `add_marker`, `draw_trendline`, `plot_series` (custom or forecast lines, may extend into the future), `remove_overlay`, `clear_overlays`.

Every request also includes the current chart (symbol, timeframe, price summary, overlays) in the system prompt; the chip in the input box toggles that.

## Project layout

```
server/                     Node server (no runtime dependencies)
  server.js                 routes + startup; serves dist/, or src/ through Vite middleware with --dev
  staticFiles.js            serves dist/
  marketRoutes.js           /api/market/chart/:symbol, /api/market/quotes, /api/macro/global-m2 (validation + errors)
  yahooFinance.js           Yahoo client: request sharing, stale-while-revalidate cache, batching, normalization
  tradingView.js            minimal TradingView chart-WebSocket client
  tradingViewMarket.js      US02Y/US05Y/US10Y/US30Y/USINTR and BTCUSD from TradingView, shaped like Yahoo chart/quote responses
  globalM2.js               Global M2: 18 countries' money supply in USD (daily FX), summed per day
  llmProxy.js               /api/llm/* → your model server (streaming)
  httpUtils.js              JSON/body helpers, same-origin guard
scripts/serve.ps1           Node-free static server for dist/
index.html                  Vite entry (mounts src/main.jsx into #root)
vite.config.js              React plugin, builds to dist/
public/assets/              favicon (copied as-is)
src/
  main.jsx                  composition root: builds services and renders <App/>
  app/
    App.jsx                 shell: panels, navbar, one page per route
    context.js              ServicesContext (shared services), LayoutContext (panels, fullscreen host)
    hooks.js                useStoreValue, useEmitterValue, useFlash, useDismiss, useVisibleInterval…
  pages/                    HomePage, StockPage, OptionsPage
  components/
    chart/                  StockChartView (React host for the canvas engine), useChartData (load + live
                            ticks into a ChartFeed), FullscreenChart, OverlayLegend, RsiPane, ChartBits
    assistant/              AISidebar, MessageList, Composer, SettingsPanel
    Navbar, SearchBox, IndicatorsSidebar, PriceHeader, ListsPanel, MovingAveragesPanel, OptionChainPanel, …
  styles/                   theme.css (Robinhood dark tokens), base, navbar, pages, chart, sidebar, options
  config.js                 timeframes, defaults, palette
  core/                     EventEmitter, Store (observable state), Router (hash routes)
  data/tickers.js           ticker catalog + company profiles
  services/
    marketData/             MarketDataService (caching, batching, live-tick merging, prefetch),
                            LiveDataSource, LivePriceFeed (WebSocket + polling fallback), yahooStreamDecoder,
                            QuoteBatcher, SimulatedDataSource (offline demo only), seriesUtils
    WatchlistService.js
  chart/
    StockChart.js           canvas chart engine (line/area/candles, hover scrub, zoom/pan in navigable mode)
    ChartFeed.js            one page's chart data, fanned out to the page chart and the fullscreen chart
    ChartController.js      the API that UI controls and AI tools call
    overlays.js             overlay model: validate specs → drawing primitives
    indicators.js           SMA, EMA, Bollinger, VWAP, regression
    scales.js, colors.js, renderers/
  ai/
    ChatSession.js          agent loop: stream → tool calls → approvals → results → repeat
    systemPrompt.js, toolCallParser.js, aiSettings.js
    tools/                  ToolRegistry (schema + argument coercion), chartTools
    providers/              BaseProvider, OpenAICompatibleProvider, MockProvider, registry
```

The app state lives outside React in the `Store`, so the AI tools (through `ChartController`) and the
components share it: components subscribe with `useStoreValue(key)`. The canvas chart engine stays
framework-free; `StockChartView` creates it and attaches it to the page's `ChartFeed`.

## Extending

- **Another model backend:** subclass `BaseProvider` (implement `streamChat()` to yield `text` / `reasoning` / `tool_call` / `done` events) and register it in `ai/providers/providerRegistry.js`. It then shows up in Settings.
- **Another chart capability:** add a method to `ChartController` (or a new overlay type in `chart/overlays.js` plus its drawing in `renderers/overlayRenderer.js`), then register a tool for it in `ai/tools/chartTools.js`.

## Notes

- **Analysis only.** There is no trading or portfolio; nothing here is financial advice.
- Not affiliated with Robinhood; the look is inspired by its dark mode.
- `window.stoinks` in the browser console exposes the store, services and chat session for debugging.
