import { BaseProvider, abortError } from './BaseProvider.js';
import { TICKERS } from '../../data/tickers.js';
import { linearRegression } from '../../chart/indicators.js';
import { uid } from '../../utils/id.js';

/** @typedef {import('./BaseProvider.js').ChatMessage} ChatMessage */
/** @typedef {import('./BaseProvider.js').StreamEvent} StreamEvent */

/**
 * What the conversation says about the current request.
 * @typedef {object} Turn
 * @property {string} userText The latest real user message.
 * @property {number} step How many tool-calling phases have already run for it.
 * @property {Array<{ name: string, outcome: { ok: boolean, result?: any, error?: string } }>} results Tool results so far.
 */

/** @typedef {{ name: string, args: Record<string, any> }} PlannedCall A tool call to make. */

/**
 * One model turn of a plan.
 * @typedef {object} Phase
 * @property {(calls: PlannedCall[]) => string} [say] Text streamed before the tool calls.
 * @property {(turn: Turn) => PlannedCall[]} build Tool calls for this turn (may depend on earlier results).
 */

/**
 * How the demo model will handle a request.
 * @typedef {object} Plan
 * @property {Phase[]} phases
 * @property {(turn: Turn) => string} summarize Final reply once all phases have run.
 */

/**
 * Built-in, offline "demo model": a few regex rules that turn common requests into real tool calls,
 * so the whole pipeline (streaming, tool execution, approvals, chart updates) can be tried before a
 * local LLM is connected. It reads the conversation exactly like a real model would: from the
 * OpenAI-format messages, including tool results.
 *
 * Each user request becomes a *plan* of phases. Each model turn runs the next phase's tool calls;
 * once every phase has run, the turn writes a short summary from the tool results.
 */
export class MockProvider extends BaseProvider {
  /** @returns {string} */
  get label() {
    return 'Demo model';
  }

  /** @returns {boolean} */
  get supportsNativeTools() {
    return true;
  }

  /** @returns {Promise<string[]>} The single pseudo-model `demo`. */
  async listModels() {
    return ['demo'];
  }

  /**
   * Run the next phase of the plan for the latest user request, or write the final reply.
   * @param {object} request
   * @param {ChatMessage[]} request.messages
   * @param {AbortSignal} [request.signal]
   * @returns {AsyncGenerator<StreamEvent>}
   */
  async *streamChat({ messages, signal }) {
    const turn = readTurn(messages);
    const plan = buildPlan(turn.userText);
    await sleep(220, signal);

    if (turn.step < plan.phases.length) {
      const phase = plan.phases[turn.step];
      const calls = phase.build(turn);
      if (calls.length) {
        const intro = phase.say?.(calls) ?? '';
        if (intro) yield* typeOut(intro, signal);
        for (const call of calls) {
          yield { type: 'tool_call', call: { id: uid('call'), name: call.name, arguments: JSON.stringify(call.args) } };
        }
        yield { type: 'done', finishReason: 'tool_calls' };
        return;
      }
    }

    yield* typeOut(plan.summarize(turn), signal);
    yield { type: 'done', finishReason: 'stop' };
  }
}

// ---- conversation reading ---------------------------------------------------------------------

/**
 * Find the latest user request and collect the tool calls and results that followed it.
 * Prompt-based tool results (user messages starting with `<tool_result`) don't count as requests.
 * @param {ChatMessage[]} messages
 * @returns {Turn}
 */
function readTurn(messages) {
  let start = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === 'user' && !String(m.content).startsWith('<tool_result')) {
      start = i;
      break;
    }
  }
  const names = new Map();
  const results = [];
  let step = 0;
  for (const m of messages.slice(start + 1)) {
    if (m.role === 'assistant' && m.tool_calls?.length) {
      step += 1;
      for (const call of m.tool_calls) names.set(call.id, call.function?.name);
    } else if (m.role === 'tool') {
      let outcome;
      try {
        outcome = JSON.parse(m.content);
      } catch {
        outcome = { ok: false, error: String(m.content) };
      }
      results.push({ name: names.get(m.tool_call_id) ?? m.name, outcome });
    }
  }
  return { userText: start >= 0 ? String(messages[start].content) : '', step, results };
}

// ---- intent parsing ---------------------------------------------------------------------------

/** Company names (lower case) the demo recognizes, mapped to their tickers. */
const NAME_ALIASES = {
  apple: 'AAPL',
  microsoft: 'MSFT',
  nvidia: 'NVDA',
  tesla: 'TSLA',
  amazon: 'AMZN',
  google: 'GOOGL',
  alphabet: 'GOOGL',
  facebook: 'META',
  netflix: 'NFLX',
  disney: 'DIS',
  'coca-cola': 'KO',
  coke: 'KO',
  's&p 500': 'SPY',
  nasdaq: 'QQQ',
};
/** Upper-case words that look like tickers but aren't. */
const NOT_TICKERS = new Set(['SMA', 'EMA', 'VWAP', 'RSI', 'MACD', 'ATR', 'BB', 'MA', 'YTD', 'MAX', 'ETF', 'AI', 'ET', 'UTC', 'OK', 'ME', 'IT', 'A', 'I']);

/** [pattern on lower-case text, timeframe id], checked in order. */
const TIMEFRAME_RULES = [
  [/\b(ytd|year to date)\b/, 'YTD'],
  [/\b(max|all[- ]time|all history|since ipo)\b/, 'MAX'],
  [/\b(5\s?y(ears?|rs?)?|five years?)\b/, '5Y'],
  [/\b(1\s?y(ear|r)?|one year|past year|12 months|52[- ]weeks?)\b/, '1Y'],
  [/\b(3\s?m(onths?)?|three months?|quarter)\b/, '3M'],
  [/\b(1\s?m(onth)?|one month|past month|30 days)\b/, '1M'],
  [/\b(1\s?w(eek)?|one week|past week|5\s?d(ays)?)\b/, '1W'],
  [/\b(1\s?d(ay)?|one day|intraday)\b/, '1D'],
];

/**
 * Ticker mentioned in a request: a `$cashtag`, "open XYZ", a company name, or a catalog ticker in caps.
 * @param {string} text Original-case request text.
 * @returns {string | null}
 */
function findSymbol(text) {
  const cashtag = text.match(/\$([A-Za-z]{1,5})\b/);
  if (cashtag) return cashtag[1].toUpperCase();
  const verb = text.match(/\b(?:show|open|switch to|go to|load|pull up|view|look at)\s+(?:me\s+)?(?:the\s+)?([A-Za-z.]{1,6})\b/i);
  if (verb) {
    const word = verb[1];
    const upper = word.toUpperCase();
    if (TICKERS[upper]) return upper;
    if (word === upper && /^[A-Z]{1,5}$/.test(word) && !NOT_TICKERS.has(upper)) return upper;
  }
  const lower = text.toLowerCase();
  for (const [name, symbol] of Object.entries(NAME_ALIASES)) {
    if (new RegExp(`(^|[^a-z])${name.replace(/[.*+?^${}()|[\]\\&]/g, '\\$&')}([^a-z]|$)`).test(lower)) return symbol;
  }
  for (const match of text.matchAll(/\b([A-Z]{2,5})\b/g)) if (TICKERS[match[1]]) return match[1];
  return null;
}

/**
 * @param {string} lower Lower-case request text.
 * @returns {string | null} Timeframe id mentioned, if any.
 */
function findTimeframe(lower) {
  for (const [pattern, id] of TIMEFRAME_RULES) if (pattern.test(lower)) return id;
  return null;
}

/**
 * Moving averages asked for, e.g. "20 day SMA", "EMA 50", "50 and 200 day moving averages".
 * @param {string} lower Lower-case request text.
 * @returns {Array<{ kind: 'sma' | 'ema', period: number }>} Unique entries; the period defaults to 20.
 */
function findMovingAverages(lower) {
  const found = [];
  const seen = new Set();
  const add = (kind, period) => {
    const key = `${kind}:${period}`;
    if (period >= 2 && period <= 500 && !seen.has(key)) {
      seen.add(key);
      found.push({ kind, period });
    }
  };
  const kindOf = (word) => (/^e|exponential/.test(word) ? 'ema' : 'sma');
  for (const m of lower.matchAll(/(\d{1,3})\s*(?:,|and|&)\s*(\d{1,3})[\s-]*(?:day|period|bar)?s?\s*(smas?|emas?|(?:simple |exponential )?moving averages?)/g)) {
    add(kindOf(m[3]), Number(m[1]));
    add(kindOf(m[3]), Number(m[2]));
  }
  for (const m of lower.matchAll(/(?:(\d{1,3})[\s-]*(?:day|period|bar|d)?s?\s*)?\b(smas?|emas?|(?:simple |exponential )?moving averages?|ma)\b(?:\s*\(?\s*(\d{1,3})\s*\)?)?/g)) {
    if (m[2] === 'ma' && !m[1] && !m[3]) continue;
    add(kindOf(m[2]), Number(m[1] ?? m[3] ?? 20));
  }
  return found;
}

/**
 * Turn a request into phases: navigation and display changes first, then price data (if levels or
 * a projection need it), then the overlays, then removal or a chart summary.
 * @param {string} text The user's request.
 * @returns {Plan}
 */
function buildPlan(text) {
  const lower = text.toLowerCase();
  const nav = [];
  const direct = [];

  const symbol = findSymbol(text);
  if (symbol) nav.push({ name: 'set_symbol', args: { symbol } });

  const crosses = /golden cross|death cross/.test(lower);
  const timeframe = findTimeframe(lower) ?? (crosses ? '1Y' : null);
  if (timeframe) nav.push({ name: 'set_timeframe', args: { timeframe } });

  if (/candle/.test(lower)) nav.push({ name: 'set_chart_type', args: { type: 'candlestick' } });
  else if (/\barea\b/.test(lower)) nav.push({ name: 'set_chart_type', args: { type: 'area' } });
  else if (/\bline (chart|graph|view)\b/.test(lower)) nav.push({ name: 'set_chart_type', args: { type: 'line' } });

  const hide = (word) => new RegExp(`(hide|remove|no|without|turn off|disable)\\s+(the\\s+)?${word}`).test(lower);
  const options = {};
  if (/volume/.test(lower)) options.show_volume = !hide('volume');
  if (/\b(grid|axis|axes|price scale)\b/.test(lower)) options.show_grid = !hide('(grid|axis|axes)');
  if (Object.keys(options).length) nav.push({ name: 'set_chart_options', args: options });

  const clearing =
    /^\s*(clear|reset)\b/.test(lower) ||
    (/\b(clear|remove|delete|reset|wipe)\b/.test(lower) && /\b(all|everything|overlays|drawings|indicators|annotations)\b/.test(lower));
  if (clearing) nav.push({ name: 'clear_overlays', args: {} });
  const removing = !clearing && /\b(remove|delete|get rid of|drop|take off)\b/.test(lower);

  if (crosses) {
    direct.push({ name: 'add_indicator', args: { kind: 'sma', period: 50, color: '#F5A623' } });
    direct.push({ name: 'add_indicator', args: { kind: 'sma', period: 200, color: '#4FC3F7' } });
  } else if (!clearing && !removing) {
    for (const ma of findMovingAverages(lower)) direct.push({ name: 'add_indicator', args: ma });
  }
  if (!clearing && !removing) {
    if (/bollinger|\bbands?\b/.test(lower)) direct.push({ name: 'add_indicator', args: { kind: 'bollinger', period: 20, std_dev: 2 } });
    if (/vwap/.test(lower)) direct.push({ name: 'add_indicator', args: { kind: 'vwap' } });
    if (/trend ?line|regression|best fit/.test(lower)) direct.push({ name: 'add_indicator', args: { kind: 'linear_regression' } });
    if (/\b(mark|annotate|label|flag|show|highlight|pin)\b.*\b(highs?|lows?|peak|bottom)\b|\bhighs? and lows?\b/.test(lower)) {
      direct.push({ name: 'add_marker', args: { time: 'high', text: 'High', color: '#00C805' } });
      direct.push({ name: 'add_marker', args: { time: 'low', text: 'Low', position: 'below', color: '#FF5000' } });
    }
  }

  const wantsLevels = !clearing && !removing && /support|resistance|key levels|price levels/.test(lower);
  const wantsProjection = !clearing && !removing && /project|forecast|predict|extrapolat|where .* (go|head)/.test(lower);
  const wantsSummary =
    !nav.length && !direct.length && !wantsLevels && !wantsProjection && !removing &&
    /\b(price|how('s| is)|doing|summar|explain|describe|analy[sz]e|overview|what('s| is) (going on|happening))\b/.test(lower);

  const phases = [];
  if (nav.length) phases.push({ say: () => navIntro(nav), build: () => nav });
  if (wantsLevels || wantsProjection) {
    phases.push({ say: () => 'Let me pull the price data first.', build: () => [{ name: 'get_price_data', args: { max_points: 120 } }] });
  }
  if (direct.length || wantsLevels || wantsProjection) {
    phases.push({
      build: (turn) => [
        ...direct,
        ...(wantsLevels ? levelCalls(turn) : []),
        ...(wantsProjection ? projectionCalls(turn) : []),
      ],
    });
  }
  if (removing) {
    phases.push({ build: () => [{ name: 'get_chart_state', args: {} }] });
    phases.push({ build: (turn) => removalCalls(turn, lower) });
  }
  if (wantsSummary) phases.push({ build: () => [{ name: 'get_chart_state', args: {} }] });

  return { phases, summarize: (turn) => summarize(turn, { wantsSummary, removing, understood: phases.length > 0 }) };
}

/** [words in the request, which described overlays (from get_chart_state) they refer to]. */
const REMOVAL_MATCHERS = [
  [/\bsmas?\b|simple moving/, (o) => o.kind === 'sma'],
  [/\bemas?\b|exponential/, (o) => o.kind === 'ema'],
  [/moving averages?|\bma\b/, (o) => o.kind === 'sma' || o.kind === 'ema'],
  [/bollinger|\bbands?\b/, (o) => o.kind === 'bollinger'],
  [/vwap/, (o) => o.kind === 'vwap'],
  [/trend/, (o) => o.kind === 'linear_regression' || o.type === 'trendline'],
  [
    /support|resistance|levels?|price lines?/,
    (o, lower) => o.type === 'price_line' && (!/support|resistance/.test(lower) || lower.includes(String(o.label ?? '').toLowerCase() || '\u0000')),
  ],
  [/markers?|annotations?|labels?/, (o) => o.type === 'marker'],
  [/projections?|forecasts?|series/, (o) => o.type === 'series'],
  [/zones?|highlights?|shading/, (o) => o.type === 'price_zone' || o.type === 'time_zone'],
];

/**
 * `remove_overlay` calls for the overlays a removal request refers to, by kind, period
 * ("remove the 50 SMA") or id ("remove o3").
 * @param {Turn} turn Must include a successful get_chart_state result.
 * @param {string} lower Lower-case request text.
 * @returns {PlannedCall[]}
 */
function removalCalls(turn, lower) {
  const state = [...turn.results].reverse().find((r) => r.name === 'get_chart_state' && r.outcome?.ok)?.outcome.result;
  const overlays = state?.overlays ?? [];
  const numbers = [...lower.matchAll(/\b(\d{1,3})\b/g)].map((m) => Number(m[1]));
  const ids = new Set([...lower.matchAll(/\bo(\d+)\b/g)].map((m) => `o${m[1]}`));
  for (const [pattern, matches] of REMOVAL_MATCHERS) {
    if (!pattern.test(lower)) continue;
    for (const overlay of overlays) {
      if (!matches(overlay, lower)) continue;
      if (overlay.period && numbers.length && !numbers.includes(overlay.period)) continue;
      ids.add(overlay.id);
    }
  }
  return [...ids].filter((id) => overlays.some((o) => o.id === id)).map((id) => ({ name: 'remove_overlay', args: { id } }));
}

/**
 * One sentence announcing the navigation calls, e.g. "Opening **NVDA**, switching to **1Y**."
 * @param {PlannedCall[]} nav
 * @returns {string}
 */
function navIntro(nav) {
  const parts = [];
  for (const { name, args } of nav) {
    if (name === 'set_symbol') parts.push(`opening **${args.symbol}**`);
    if (name === 'set_timeframe') parts.push(`switching to **${args.timeframe}**`);
    if (name === 'set_chart_type') parts.push(`changing to a **${args.type}** chart`);
    if (name === 'clear_overlays') parts.push('clearing the chart');
    if (name === 'set_chart_options') parts.push('updating chart options');
  }
  const sentence = parts.join(', ');
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

// ---- data-driven calls ------------------------------------------------------------------------

/**
 * @param {Turn} turn
 * @returns {Record<string, any> | null} The latest successful get_price_data result.
 */
function latestPriceData(turn) {
  for (let i = turn.results.length - 1; i >= 0; i--) {
    const r = turn.results[i];
    if (r.name === 'get_price_data' && r.outcome?.ok) return r.outcome.result;
  }
  return null;
}

/**
 * Support and resistance lines: the average of the three most extreme swing lows and highs
 * (pivots over a ±3-bar window).
 * @param {Turn} turn Must include price data.
 * @returns {PlannedCall[]} Two `add_price_line` calls, or none without data.
 */
function levelCalls(turn) {
  const data = latestPriceData(turn);
  if (!data?.rows?.length) return [];
  const highs = data.rows.map((r) => r[2]);
  const lows = data.rows.map((r) => r[3]);
  const window = 3;
  const pivotHighs = [];
  const pivotLows = [];
  for (let i = window; i < data.rows.length - window; i++) {
    const hiSlice = highs.slice(i - window, i + window + 1);
    const loSlice = lows.slice(i - window, i + window + 1);
    if (highs[i] === Math.max(...hiSlice)) pivotHighs.push(highs[i]);
    if (lows[i] === Math.min(...loSlice)) pivotLows.push(lows[i]);
  }
  const average = (list) => list.reduce((a, b) => a + b, 0) / list.length;
  const resistance = average((pivotHighs.length ? pivotHighs : highs).sort((a, b) => b - a).slice(0, 3));
  const support = average((pivotLows.length ? pivotLows : lows).sort((a, b) => a - b).slice(0, 3));
  const round = (v) => Math.round(v * 100) / 100;
  return [
    { name: 'add_price_line', args: { price: round(resistance), label: 'Resistance', color: '#F5A623', style: 'dashed' } },
    { name: 'add_price_line', args: { price: round(support), label: 'Support', color: '#4FC3F7', style: 'dashed' } },
  ];
}

/**
 * A dashed line extending the slope of the last (up to) 40 closes into the future.
 * @param {Turn} turn Must include price data with at least 5 rows.
 * @returns {PlannedCall[]} One `plot_series` call, or none.
 */
function projectionCalls(turn) {
  const data = latestPriceData(turn);
  if (!data?.rows || data.rows.length < 5) return [];
  const rows = data.rows;
  const closes = rows.map((r) => r[4]);
  const recent = closes.slice(-Math.min(40, closes.length));
  const { slope } = linearRegression(recent);
  const times = rows.map((r) => Date.parse(r[0]));
  const steps = times.slice(1).map((t, i) => t - times[i]).sort((a, b) => a - b);
  const step = steps[Math.floor(steps.length / 2)] || 86_400_000;
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(rows[0][0]);
  const format = (t) => (dateOnly ? new Date(t).toISOString().slice(0, 10) : new Date(t).toISOString());
  const horizon = Math.max(5, Math.round(rows.length * 0.15));
  const lastTime = times[times.length - 1];
  const lastClose = closes[closes.length - 1];
  const points = [{ time: rows[rows.length - 1][0], value: lastClose }];
  for (let k = 1; k <= horizon; k++) {
    points.push({ time: format(lastTime + k * step), value: Math.round((lastClose + slope * k) * 100) / 100 });
  }
  return [{ name: 'plot_series', args: { label: 'Linear projection', points, color: '#C792EA', style: 'dashed' } }];
}

// ---- final answer -----------------------------------------------------------------------------

/** Reply for requests the demo model doesn't understand. */
const HELP = [
  "I'm the built-in **demo model**, a small rule-based stand-in so you can try this panel before connecting a real LLM. I understand requests like:",
  '',
  '- "Add a 20 day SMA" · "EMA 50" · "Show Bollinger Bands" · "Add VWAP"',
  '- "Draw support and resistance" · "Mark the high and low"',
  '- "Project the trend" · "Add a trend line" · "Golden cross on TSLA"',
  '- "Switch to candlesticks" · "Show volume" · "Show 1Y" · "Open NVDA"',
  '- "Clear the chart"',
  '',
  'Open **Settings** (the sliders icon above) to connect a local model such as Kimi through Ollama, LM Studio, llama.cpp or vLLM.',
].join('\n');

/**
 * Final reply: a price summary, or the gist of what changed plus any warnings and failures.
 * @param {Turn} turn
 * @param {object} flags
 * @param {boolean} flags.wantsSummary The user asked how the stock is doing.
 * @param {boolean} flags.removing The user asked to remove something.
 * @param {boolean} flags.understood False shows the help text.
 * @returns {string} Markdown.
 */
function summarize(turn, { wantsSummary, removing, understood }) {
  if (!understood) return HELP;
  const failures = turn.results.filter((r) => !r.outcome?.ok);
  const done = turn.results.filter((r) => r.outcome?.ok && r.name !== 'get_price_data' && r.name !== 'get_chart_state');

  if (wantsSummary) {
    const state = turn.results.find((r) => r.name === 'get_chart_state' && r.outcome?.ok)?.outcome.result;
    if (!state?.symbol) return 'No stock chart is open right now. Search for a ticker or say "open AAPL".';
    if (state.last_price == null) return `I couldn't read prices for ${state.symbol}: ${state.error ?? 'no data'}.`;
    const direction = state.change >= 0 ? 'up' : 'down';
    return (
      `**${state.symbol}** is at **${state.last_price}**, ${direction} ${Math.abs(state.change_percent)}% ` +
      `(${state.change >= 0 ? '+' : ''}${state.change}) over the ${state.timeframe} range. ` +
      `Range high ${state.high.price}, low ${state.low.price}.` +
      (state.data_source === 'simulated' ? ' _(Simulated prices.)_' : '')
    );
  }

  // The tool rows already list every step, so the reply just adds the gist.
  const overlays = done.map((r) => r.outcome.result?.overlay).filter(Boolean);
  const levels = overlays.filter((o) => o.type === 'price_line');
  const projections = overlays.filter((o) => o.type === 'series');
  const others = overlays.filter((o) => o.type !== 'price_line' && o.type !== 'series');
  const actions = done.filter((r) => !r.outcome.result?.overlay).map((r) => r.outcome.result?.message).filter(Boolean);

  const parts = [];
  if (actions.length) parts.push(actions.join(' '));
  if (others.length) parts.push(`Added ${joinList(others.map((o) => (o.type === 'marker' ? `a “${o.text}” marker` : `**${o.label ?? o.type}**`)))}.`);
  if (levels.length) {
    parts.push(`${joinList(levels.map((o) => `${o.label || 'Level'} at **${o.price}**`))}, averaged from recent swing highs and lows.`);
  }
  if (projections.length) {
    parts.push('The dashed line extends the recent linear trend. It is a naive extrapolation, not a forecast.');
  }
  const notes = done.flatMap((r) => r.outcome.result?.warnings ?? []).map((w) => `_Note: ${w}_`);
  const lines = parts.length ? [parts.join(' ')] : [];
  lines.push(...notes);
  if (failures.length) {
    lines.push(parts.length ? '' : 'That did not work:');
    for (const r of failures) lines.push(`- \`${r.name}\`: ${r.outcome?.error ?? 'failed'}`);
  }
  if (!lines.length) {
    lines.push(removing ? "I couldn't find a matching overlay on this chart." : "I couldn't find enough price data to do that.");
  }
  return lines.join('\n');
}

/**
 * "a, b and c".
 * @param {string[]} items
 * @returns {string}
 */
function joinList(items) {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// ---- streaming helpers ------------------------------------------------------------------------

/**
 * Stream text a few characters at a time, like a real model.
 * @param {string} text
 * @param {AbortSignal} [signal]
 * @returns {AsyncGenerator<StreamEvent>}
 */
async function* typeOut(text, signal) {
  for (let i = 0; i < text.length; i += 4) {
    await sleep(8, signal);
    yield { type: 'text', delta: text.slice(i, i + 4) };
  }
}

/**
 * Wait, rejecting with an AbortError as soon as `signal` aborts.
 * @param {number} ms
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 */
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(abortError());
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
