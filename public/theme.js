// Pure theme logic: schema, Pacific-time helpers and the resolver. No DOM.
// Contract: docs/phases/PHASE-4.md, "Settings: theme key" and "Resolving the theme".
import { sunTimes } from './sun.js';

export const DEFAULT_THEME = Object.freeze({ mode: 'sun', darkFrom: '19:00', darkTo: '07:00', nightDim: false });

export const THEME_MODES = Object.freeze(['sun', 'light', 'dark', 'schedule', 'system']);

/** Embarcadero: the fallback until a departures payload brings the station's coordinates. */
export const FALLBACK_COORDS = Object.freeze({ lat: 37.7929, lon: -122.3971 });

const THEME_KEYS = Object.keys(DEFAULT_THEME);
const TIME_RE = /^([01]\d|2[0-3]):(00|30)$/;
const DAY_MIN = 1440;
const NIGHT_FROM = 23 * 60; // night palette window, Pacific: [23:00, 05:00)
const NIGHT_TO = 5 * 60;

/** Same as the server: a JSON-style object (prototype Object.prototype or null). */
export function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Same rules as the server's validateTheme: exactly the 4 keys, a known mode, "HH:00"/"HH:30"
 * times (24 h) that differ, and a boolean nightDim.
 * @returns {{ ok: true, theme: object } | { ok: false }}
 */
export function validateTheme(t) {
  if (!isPlainObject(t)) return { ok: false };
  const keys = Object.keys(t);
  if (keys.length !== THEME_KEYS.length || !THEME_KEYS.every((k) => Object.hasOwn(t, k))) return { ok: false };
  const { mode, darkFrom, darkTo, nightDim } = t;
  if (!THEME_MODES.includes(mode)) return { ok: false };
  if (typeof darkFrom !== 'string' || !TIME_RE.test(darkFrom)) return { ok: false };
  if (typeof darkTo !== 'string' || !TIME_RE.test(darkTo)) return { ok: false };
  if (darkFrom === darkTo) return { ok: false };
  if (typeof nightDim !== 'boolean') return { ok: false };
  return { ok: true, theme: { mode, darkFrom, darkTo, nightDim } };
}

// ---------- Pacific time ----------

const laFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
});

function laParts(date) {
  const out = {};
  for (const p of laFmt.formatToParts(date)) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return out;
}

/** Minute of the day (0..1439) on the Pacific clock. */
export function laMinutes(date) {
  const p = laParts(date);
  return (p.hour % 24) * 60 + p.minute;
}

/** The Pacific calendar date, `{ y, m, d }` with m = 1..12. */
export function laDate(date) {
  const p = laParts(date);
  return { y: p.year, m: p.month, d: p.day };
}

/** Pacific UTC offset in minutes at `date` (-480 PST, -420 PDT). */
function laOffset(date) {
  const p = laParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute);
  return Math.round((asUtc - Math.floor(date.getTime() / 60_000) * 60_000) / 60_000);
}

const nextDay = ({ y, m, d }) => {
  const t = new Date(Date.UTC(y, m - 1, d + 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
};

// ---------- Schedule times ----------

/** "19:30" → 1170. */
export function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

/** 1170 → "19:30". */
export function fromMinutes(min) {
  const m = ((min % DAY_MIN) + DAY_MIN) % DAY_MIN;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** "19:00" → "7:00 PM", "00:30" → "12:30 AM" (the board's clock style). */
export function formatHHMM(hhmm) {
  const min = toMinutes(hhmm);
  const h = Math.floor(min / 60);
  return `${h % 12 || 12}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/**
 * One −/+ tap on a schedule time: `step` minutes (±30), wrapping around midnight. A step that
 * would make the time equal `other` skips one more step.
 * @returns {string} the new "HH:MM"
 */
export function stepTime(value, step, other) {
  let next = toMinutes(value) + step;
  if (fromMinutes(next) === other) next += step;
  return fromMinutes(next);
}

// ---------- Resolver ----------

const sunCache = new Map();

function cachedSun(day, lat, lon) {
  const key = `${day.y}-${day.m}-${day.d}|${lat.toFixed(4)},${lon.toFixed(4)}`;
  let v = sunCache.get(key);
  if (!v) {
    if (sunCache.size >= 8) sunCache.clear();
    v = sunTimes(day, lat, lon);
    sunCache.set(key, v);
  }
  return v;
}

const validCoords = (c) => Number.isFinite(c?.lat) && Number.isFinite(c?.lon)
  && Math.abs(c.lat) <= 90 && Math.abs(c.lon) <= 180;

function resolveSun(now, coords) {
  const { lat, lon } = validCoords(coords) ? coords : FALLBACK_COORDS;
  const day = laDate(now);
  const today = cachedSun(day, lat, lon);
  if (today.polar) return { dark: today.polar === 'night', nextChange: null };
  const t = now.getTime();
  if (t < today.sunrise.getTime()) return { dark: true, nextChange: today.sunrise };
  if (t < today.sunset.getTime()) return { dark: false, nextChange: today.sunset };
  const tomorrow = cachedSun(nextDay(day), lat, lon);
  return { dark: true, nextChange: tomorrow.sunrise }; // null if tomorrow is polar
}

/** The instant the Pacific clock next reads `target` (minute of day), after `now`. */
function nextClock(now, current, target) {
  const delta = (target - current + DAY_MIN) % DAY_MIN || DAY_MIN;
  const naive = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + delta * 60_000);
  // Across a DST change the wall clock moves by an hour: correct for it.
  const corrected = new Date(naive.getTime() - (laOffset(naive) - laOffset(now)) * 60_000);
  if (corrected > now && laMinutes(corrected) === target) return corrected;
  return naive; // the target time doesn't exist that day (spring forward): close enough
}

function resolveSchedule(now, from, to) {
  const m = laMinutes(now);
  const f = toMinutes(from);
  const t = toMinutes(to);
  const dark = f < t ? m >= f && m < t : m >= f || m < t;
  return { dark, nextChange: nextClock(now, m, dark ? t : f) };
}

/**
 * Which theme to show right now.
 * - sun: dark before today's sunrise or from today's sunset (Pacific date, station coords;
 *   FALLBACK_COORDS if `coords` is missing or invalid). Polar day/night → light/dark.
 * - schedule: dark in [darkFrom, darkTo) on the Pacific clock; crosses midnight if from > to.
 * - system: `systemDark`. light / dark: fixed.
 * `night` is true when nightDim is on, the theme is dark and the Pacific time is in [23:00, 05:00).
 * `nextChange` is when `theme` next flips (sun and schedule), else null. Night-window edges
 * are not included. An invalid `theme` setting resolves as DEFAULT_THEME.
 *
 * @param {{ theme: object, now: Date, coords?: { lat: number, lon: number }|null, systemDark?: boolean }} input
 * @returns {{ theme: 'light'|'dark', night: boolean, nextChange: Date|null }}
 */
export function resolveTheme({ theme, now, coords, systemDark }) {
  const v = validateTheme(theme);
  const t = v.ok ? v.theme : DEFAULT_THEME;
  const at = now instanceof Date && Number.isFinite(now.getTime()) ? now : new Date();
  let r;
  switch (t.mode) {
    case 'light': r = { dark: false, nextChange: null }; break;
    case 'dark': r = { dark: true, nextChange: null }; break;
    case 'system': r = { dark: systemDark === true, nextChange: null }; break;
    case 'schedule': r = resolveSchedule(at, t.darkFrom, t.darkTo); break;
    default: r = resolveSun(at, coords);
  }
  let night = false;
  if (r.dark && t.nightDim) {
    const m = laMinutes(at);
    night = m >= NIGHT_FROM || m < NIGHT_TO;
  }
  return { theme: r.dark ? 'dark' : 'light', night, nextChange: r.nextChange };
}
