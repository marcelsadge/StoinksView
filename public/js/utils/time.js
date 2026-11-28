import { MARKET_TIMEZONE } from '../config.js';

/**
 * Market-clock helpers. Session math happens in US/Eastern regardless of the viewer's time zone.
 * A "civil day" is a calendar date encoded as UTC noon, which keeps day arithmetic DST-proof.
 */
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const SESSION_OPEN_MINUTES = 9 * 60 + 30;
export const SESSION_CLOSE_MINUTES = 16 * 60;

const zonedFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TIMEZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Wall-clock parts of an instant in the market time zone. */
export function getMarketParts(ms) {
  const parts = {};
  for (const { type, value } of zonedFormatter.formatToParts(new Date(ms))) parts[type] = value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

function zoneOffset(ms) {
  const p = getMarketParts(ms);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - (ms - (ms % 1000));
}

/** UTC timestamp for a wall-clock time in the market time zone. */
export function marketTimeToUtc(year, month, day, hour, minute = 0) {
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  let utc = wall - zoneOffset(wall);
  utc = wall - zoneOffset(utc);
  return utc;
}

export function civilDay(year, month, day) {
  return Date.UTC(year, month - 1, day, 12);
}

export function civilParts(civil) {
  const d = new Date(civil);
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), weekday: d.getUTCDay() };
}

export function isWeekday(civil) {
  const weekday = new Date(civil).getUTCDay();
  return weekday >= 1 && weekday <= 5;
}

export function previousWeekday(civil) {
  let day = civil - DAY;
  while (!isWeekday(day)) day -= DAY;
  return day;
}

/**
 * Snapshot of the US market clock. Weekends count as closed; exchange holidays are ignored,
 * which is fine for the simulator.
 */
export function getMarketClock(now = Date.now()) {
  const p = getMarketParts(now);
  const today = civilDay(p.year, p.month, p.day);
  const minutes = p.hour * 60 + p.minute;
  const tradingDay = isWeekday(today);
  let status = 'closed';
  if (tradingDay) {
    if (minutes < SESSION_OPEN_MINUTES) status = 'pre';
    else if (minutes < SESSION_CLOSE_MINUTES) status = 'open';
    else status = 'after';
  }
  // The latest session that has started: today once the bell rings, otherwise the previous weekday.
  const sessionDay = tradingDay && minutes >= SESSION_OPEN_MINUTES ? today : previousWeekday(today);
  return { now, today, minutes, status, sessionDay };
}

/** The `count` most recent weekdays ending at (and including) `lastDay`, oldest first. */
export function weekdaysEndingAt(lastDay, count) {
  const days = [];
  let day = lastDay;
  while (days.length < count) {
    if (isWeekday(day)) days.push(day);
    day -= DAY;
  }
  return days.reverse();
}

/** Regular-session open/close (9:30–16:00 ET) for a civil day, as UTC timestamps. */
export function sessionBounds(civil) {
  const { year, month, day } = civilParts(civil);
  return { open: marketTimeToUtc(year, month, day, 9, 30), close: marketTimeToUtc(year, month, day, 16, 0) };
}

/** ISO 8601 (UTC) for prompts: plain dates for daily+ bars, minute precision for intraday bars. */
export function toIsoForModel(ms, intraday) {
  const iso = new Date(ms).toISOString();
  return intraday ? `${iso.slice(0, 16)}Z` : iso.slice(0, 10);
}
