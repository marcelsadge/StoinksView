import { createRng } from '../../utils/random.js';
import { getTicker } from '../../data/tickers.js';
import { DAY, HOUR, MINUTE, civilParts, getMarketClock, sessionBounds, weekdaysEndingAt } from '../../utils/time.js';
import { aggregateBars, groupConsecutive } from './seriesUtils.js';

/**
 * Offline price generator. Produces ~10 years of deterministic daily bars per symbol plus 5-minute
 * bars for the most recent sessions, then aggregates them for each timeframe so every view of a
 * symbol is consistent. The previous session always closes at the catalog's basePrice, and today's
 * session is revealed bar-by-bar in step with the real market clock.
 */

/** @typedef {import('./seriesUtils.js').Bar} Bar */
/** @typedef {import('./seriesUtils.js').Series} Series */
/** @typedef {import('../../config.js').Timeframe} Timeframe */

/**
 * One simulated session with 5-minute detail.
 * @typedef {object} SimSession
 * @property {number} civil Civil day of the session (see utils/time.js).
 * @property {number} openT Session open (epoch milliseconds).
 * @property {number} closeT Session close (epoch milliseconds).
 * @property {Bar[]} bars 5-minute bars.
 */

/**
 * Generated price history for one symbol.
 * @typedef {object} SimHistory
 * @property {Bar[]} dailyOlder Daily bars before the intraday sessions.
 * @property {SimSession[]} sessions The most recent sessions, oldest first.
 */

const HISTORY_SESSIONS = 2520; // ≈ 10 years of trading days
const INTRADAY_SESSIONS = 23; // sessions with 5-minute detail (covers 1W and 1M)
const BAR_MS = 5 * MINUTE;
const BARS_PER_SESSION = 78; // 6.5 hours / 5 minutes
const MAX_CACHED_HISTORIES = 48;

/**
 * Daily bars are stamped 14:30 UTC (≈ the open), which keeps their UTC date equal to the session date.
 * @param {number} civil Civil day.
 * @returns {number} Epoch milliseconds.
 */
const dailyTimestamp = (civil) => civil + 2.5 * HOUR;

/** Data source for the offline demo mode. `getSeries` has the same interface as `LiveDataSource.getSeries`. */
export class SimulatedDataSource {
  /** Source id, matching the market data mode. */
  id = 'simulated';
  /** @type {Map<string, SimHistory>} Keyed by `${symbol}|${sessionDay}`. */
  #histories = new Map();

  /**
   * Simulated bars for one symbol and timeframe, consistent with every other timeframe.
   * @param {string} symbol Ticker symbol.
   * @param {Timeframe} timeframe
   * @returns {Promise<Series>}
   */
  async getSeries(symbol, timeframe) {
    const clock = getMarketClock();
    const history = this.#history(symbol, clock.sessionDay);
    const info = getTicker(symbol);
    const sessions = revealSessions(history.sessions, clock.now);
    const last = sessions[sessions.length - 1];
    const daily = history.dailyOlder.concat(
      sessions.map((s) => ({ ...aggregateBars(s.bars), t: dailyTimestamp(s.civil) })),
    );

    const base = {
      symbol,
      name: info.legalName ?? info.name,
      currency: info.kind === 'rate' ? '%' : 'USD',
      exchange: 'Simulated market',
      source: 'simulated',
      timeframe: timeframe.id,
      interval: timeframe.interval,
      session: null,
    };

    let points;
    switch (timeframe.id) {
      case '1D':
        points = last.bars;
        base.session = { start: last.openT, end: last.closeT };
        break;
      case '1W':
        points = aggregateSessions(sessions.slice(-5), 30 * MINUTE);
        break;
      case '1M':
        points = aggregateSessions(
          sessions.filter((s) => s.civil > last.civil - 30 * DAY),
          60 * MINUTE,
        );
        break;
      case '3M':
        points = daily.filter((p) => p.t >= last.civil - 91 * DAY);
        break;
      case 'YTD': {
        const yearStart = Date.UTC(civilParts(last.civil).year, 0, 1);
        points = daily.filter((p) => p.t >= yearStart);
        if (points.length === 0) points = daily.slice(-1);
        break;
      }
      case '1Y':
        points = daily.filter((p) => p.t >= last.civil - 365 * DAY);
        break;
      case '10Y':
        points = daily;
        break;
      case '5Y':
        points = groupConsecutive(
          daily.filter((p) => p.t >= last.civil - 5 * 365.25 * DAY),
          weekKey,
        );
        break;
      default:
        points = groupConsecutive(daily, monthKey);
    }

    return { ...base, points, previousClose: closeBefore(daily, points[0].t) };
  }

  /**
   * Cached history for a symbol as of a session day (rebuilt when a new session starts).
   * @param {string} symbol
   * @param {number} sessionDay Civil day of the latest session.
   * @returns {SimHistory}
   */
  #history(symbol, sessionDay) {
    const key = `${symbol}|${sessionDay}`;
    let history = this.#histories.get(key);
    if (!history) {
      history = buildHistory(symbol, sessionDay);
      this.#histories.set(key, history);
      if (this.#histories.size > MAX_CACHED_HISTORIES) {
        this.#histories.delete(this.#histories.keys().next().value);
      }
    }
    return history;
  }
}

/**
 * Generate ~10 years of daily bars plus 5-minute sessions for the last month, deterministically
 * from the symbol, then scale so the previous session closes at the catalog's `basePrice`.
 * @param {string} symbol
 * @param {number} sessionDay Civil day of the latest session.
 * @returns {SimHistory}
 */
function buildHistory(symbol, sessionDay) {
  const info = getTicker(symbol);
  const sigma = info.dailyVol ?? 0.02;
  const drift = info.dailyDrift ?? 0.0003;
  const avgVolume = info.avgVolume ?? 5e6;
  const days = weekdaysEndingAt(sessionDay, HISTORY_SESSIONS);
  const intradayStart = days.length - INTRADAY_SESSIONS;
  const rng = createRng(`stoinks:${symbol}:daily`);

  // 1) Random walk in log-price space, starting from 0.
  const dailyOlder = [];
  let prevClose = 0;
  for (let i = 0; i < intradayStart; i++) {
    const shock = rng.normal() * (rng.next() < 0.04 ? 2.6 : 1); // occasional fat-tail day
    const ret = drift + sigma * shock;
    const open = prevClose + sigma * 0.25 * rng.normal();
    const close = prevClose + ret;
    const high = Math.max(open, close) + Math.abs(rng.normal()) * sigma * 0.45;
    const low = Math.min(open, close) - Math.abs(rng.normal()) * sigma * 0.45;
    const volume = avgVolume * Math.exp(0.3 * rng.normal()) * (1 + 6 * Math.abs(ret));
    dailyOlder.push({ t: dailyTimestamp(days[i]), o: open, h: high, l: low, c: close, v: volume });
    prevClose = close;
  }

  const sessions = [];
  const stepSigma = sigma / Math.sqrt(BARS_PER_SESSION);
  for (let i = intradayStart; i < days.length; i++) {
    const civil = days[i];
    const { open: openT, close: closeT } = sessionBounds(civil);
    const dayRng = createRng(`stoinks:${symbol}:${civil}`);
    let price = prevClose + sigma * 0.25 * dayRng.normal();
    const bars = [];
    for (let b = 0; b < BARS_PER_SESSION; b++) {
      const t = openT + b * BAR_MS;
      if (t >= closeT) break;
      const o = price;
      const c = o + drift / BARS_PER_SESSION + stepSigma * dayRng.normal() * (dayRng.next() < 0.03 ? 2.5 : 1);
      const h = Math.max(o, c) + Math.abs(dayRng.normal()) * stepSigma * 0.5;
      const l = Math.min(o, c) - Math.abs(dayRng.normal()) * stepSigma * 0.5;
      const x = b / (BARS_PER_SESSION - 1);
      const profile = (0.6 + 2.4 * (x - 0.5) ** 2) / 0.8; // U-shaped intraday volume
      const v = (avgVolume / BARS_PER_SESSION) * profile * Math.exp(0.35 * dayRng.normal());
      bars.push({ t, o, h, l, c, v });
      price = c;
    }
    sessions.push({ civil, openT, closeT, bars });
    prevClose = price;
  }

  // 2) Anchor: the previous session closes exactly at basePrice.
  const anchor = sessions.length >= 2 ? sessions[sessions.length - 2].bars.at(-1).c : prevClose;
  const shift = Math.log(info.basePrice) - anchor;
  const toPrice = (bar) => ({
    t: bar.t,
    o: Math.exp(bar.o + shift),
    h: Math.exp(bar.h + shift),
    l: Math.exp(bar.l + shift),
    c: Math.exp(bar.c + shift),
    v: Math.round(bar.v),
  });

  return {
    dailyOlder: dailyOlder.map(toPrice),
    sessions: sessions.map((s) => ({ ...s, bars: s.bars.map(toPrice) })),
  };
}

/**
 * Hide bars of the in-progress session that haven't "happened" yet.
 * @param {SimSession[]} sessions
 * @param {number} now Epoch milliseconds.
 * @returns {SimSession[]} Sessions with at least one visible bar.
 */
function revealSessions(sessions, now) {
  const lastIndex = sessions.length - 1;
  return sessions
    .map((session, index) => {
      if (index < lastIndex || now >= session.closeT) return session;
      return { ...session, bars: session.bars.filter((bar) => bar.t <= now) };
    })
    .filter((session) => session.bars.length > 0);
}

/**
 * Re-bucket 5-minute session bars into longer bars aligned to each session's open.
 * @param {SimSession[]} sessions
 * @param {number} bucketMs Bar length in milliseconds.
 * @returns {Bar[]}
 */
function aggregateSessions(sessions, bucketMs) {
  const points = [];
  for (const session of sessions) {
    points.push(...groupConsecutive(session.bars, (bar) => Math.floor((bar.t - session.openT) / bucketMs)));
  }
  return points;
}

/**
 * Close of the last daily bar before `t`: the change baseline for a range starting at `t`.
 * @param {Bar[]} daily Daily bars, oldest first.
 * @param {number} t Epoch milliseconds.
 * @returns {number | null} Falls back to the first open, or null with no bars.
 */
function closeBefore(daily, t) {
  for (let i = daily.length - 1; i >= 0; i--) if (daily[i].t < t) return daily[i].c;
  return daily[0]?.o ?? null;
}

/**
 * Grouping key for weekly bars.
 * @param {Bar} point
 * @returns {number} Civil day of the Monday of the bar's week.
 */
function weekKey(point) {
  const civil = Date.UTC(...ymd(point.t), 12);
  const weekday = new Date(civil).getUTCDay();
  return civil - ((weekday + 6) % 7) * DAY; // Monday of that week
}

/**
 * Grouping key for monthly bars.
 * @param {Bar} point
 * @returns {number} Months since year 0.
 */
function monthKey(point) {
  const d = new Date(point.t);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
}

/**
 * @param {number} t Epoch milliseconds.
 * @returns {[number, number, number]} UTC year, zero-based month, day.
 */
function ymd(t) {
  const d = new Date(t);
  return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()];
}
