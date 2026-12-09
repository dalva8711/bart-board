// Pure logic for the Phase 6 extras: delays, "Leave now", advisories, elevator outages and the
// `extras` settings key. No DOM, so node --test can import it.
// Contract: docs/phases/PHASE-6.md, "Contracts" and "Design decisions".
import { isPlainObject } from './theme.js';
import { formatClock } from './model.js';

export const DEFAULT_EXTRAS = Object.freeze({ advisories: true, elevators: false, bikes: false, walkMin: 0 });

export const WALK_MIN = 0;
export const WALK_MAX = 30;
export const DELAY_SHOWN_MIN = 2; // routine 1-minute jitter is not shown
export const ADVISORY_ROTATE_MS = 15_000;

const EXTRAS_KEYS = Object.keys(DEFAULT_EXTRAS);
const ABBR_RE = /^[A-Z0-9]{4}$/;

/**
 * Exactly the 4 keys: booleans `advisories`, `elevators`, `bikes`, and an integer `walkMin` 0–30.
 * @returns {{ ok: true, extras: object } | { ok: false }}
 */
export function validateExtras(obj) {
  if (!isPlainObject(obj)) return { ok: false };
  const keys = Object.keys(obj);
  if (keys.length !== EXTRAS_KEYS.length || !EXTRAS_KEYS.every((k) => Object.hasOwn(obj, k))) return { ok: false };
  const { advisories, elevators, bikes, walkMin } = obj;
  if (typeof advisories !== 'boolean' || typeof elevators !== 'boolean' || typeof bikes !== 'boolean') return { ok: false };
  if (!Number.isInteger(walkMin) || walkMin < WALK_MIN || walkMin > WALK_MAX) return { ok: false };
  return { ok: true, extras: { advisories, elevators, bikes, walkMin } };
}

/** "+4" when BART reports a delay of 2 min or more on a train that isn't cancelled, else null. */
export function delayLabel(t) {
  if (!t || t.cancelled === true) return null;
  const d = t.delayMinutes;
  if (typeof d !== 'number' || !Number.isFinite(d) || d < DELAY_SHOWN_MIN) return null;
  return `+${Math.floor(d)}`;
}

/**
 * True when one of the row's trains is walkMin to walkMin + 1 minutes away (inclusive), not
 * cancelled and not "Leaving". Always false with walkMin 0 (Off). Minutes are never adjusted.
 */
export function leaveNow(row, walkMin) {
  if (!Number.isInteger(walkMin) || walkMin <= 0) return false;
  const times = Array.isArray(row?.times) ? row.times : [];
  return times.some((t) => t && t.cancelled !== true && t.leaving !== true &&
    typeof t.minutes === 'number' && t.minutes >= walkMin && t.minutes <= walkMin + 1);
}

/** Station abbrs named by an advisory's `station` field ("BART"/empty → system-wide, returns null). */
function advisoryStations(station) {
  const s = typeof station === 'string' ? station.trim().toUpperCase() : '';
  if (s === '' || s === 'BART') return null;
  return s.split(/[\s,;]+/).filter(Boolean);
}

/**
 * The advisories to show at `abbr`: system-wide ones (station "BART" or empty) and those that
 * name the station. Entries without text are dropped. Order is kept.
 */
export function relevantAdvisories(list, abbr) {
  if (!Array.isArray(list)) return [];
  const me = typeof abbr === 'string' ? abbr.toUpperCase() : '';
  return list.filter((a) => {
    if (!a || typeof a.text !== 'string' || a.text.trim() === '') return false;
    const named = advisoryStations(a.station);
    return named === null || (ABBR_RE.test(me) && named.includes(me));
  });
}

/** Which of `count` advisories to show at `nowMs`: switches every 15 s; 0 when count ≤ 1. */
export function advisoryIndex(count, nowMs) {
  if (!Number.isInteger(count) || count <= 1) return 0;
  const n = Number.isFinite(nowMs) ? nowMs : 0;
  return Math.floor(n / ADVISORY_ROTATE_MS) % count;
}

/** Location texts of the elevator outages at `abbr` (e.g. ["Station - Richmond/Bay Point"]). */
export function stationOutages(outages, abbr) {
  if (!Array.isArray(outages) || typeof abbr !== 'string' || !ABBR_RE.test(abbr)) return [];
  return outages
    .filter((o) => o && o.station === abbr && typeof o.text === 'string' && o.text.trim() !== '')
    .map((o) => o.text.trim());
}

/**
 * " · as of 9:41 PM" (Pacific, like the footer) when a notice response is marked `stale: true`
 * by the server, so old data is labeled instead of passed off as current; "" otherwise.
 */
export function asOfSuffix(body) {
  if (body?.stale !== true) return '';
  const t = Date.parse(body.updatedAt);
  if (!Number.isFinite(t)) return '';
  const clock = formatClock(new Date(t));
  return clock ? ` · as of ${clock}` : '';
}

/** Walk time after a −/+ tap, clamped to 0–30. A bad current value counts as 0. */
export function stepWalk(current, step) {
  const c = Number.isInteger(current) ? current : 0;
  const s = Number.isFinite(step) ? Math.trunc(step) : 0;
  return Math.min(WALK_MAX, Math.max(WALK_MIN, c + s));
}
