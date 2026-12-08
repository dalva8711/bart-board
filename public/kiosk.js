// Pure kiosk logic: reconnect backoff, the nightly reload rule and the anti-burn-in shift. No DOM.
// Contract: docs/phases/PHASE-5.md, "Design decisions" 4, 5 and 7.
import { laMinutes, laDate } from './theme.js';

/** One pixel-shift step every 3 min. */
export const PIXEL_STEP_MS = 180_000;
/** /api/health check cadence. */
export const HEALTH_MS = 300_000;
/** Timeout of the health check that gates every reload. */
export const HEALTH_TIMEOUT_MS = 5_000;

const BACKOFF_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000];
const JITTER = 0.1;

/**
 * Delay before reconnect attempt `attempt` (0-based) while our server is unreachable:
 * 2 s, 4 s, 8 s, 15 s, 30 s, then 60 s for every later attempt, each ±10 % jitter.
 * @param {number} attempt
 * @param {() => number} [rand] returns [0, 1)
 */
export function backoffDelay(attempt, rand = Math.random) {
  const i = Number.isInteger(attempt) && attempt > 0 ? Math.min(attempt, BACKOFF_MS.length - 1) : 0;
  const base = BACKOFF_MS[i];
  const r = Number(rand());
  const unit = Number.isFinite(r) ? Math.min(Math.max(r, 0), 1) : 0.5;
  return Math.round(base * (1 + JITTER * (2 * unit - 1)));
}

const NIGHTLY_MIN = 3 * 60 + 30; // 03:30 Pacific
const MIN_UPTIME_MS = 60 * 60_000;

/**
 * The Pacific "reload day" of `date`: its Pacific calendar date, or the day before if the
 * Pacific clock is still before 03:30. It changes exactly when a 03:30 boundary passes.
 * DST changes happen at 02:00, so 03:30 exists exactly once every day.
 */
function reloadDay(date) {
  const day = laDate(date);
  if (laMinutes(date) >= NIGHTLY_MIN) return Date.UTC(day.y, day.m - 1, day.d);
  return Date.UTC(day.y, day.m - 1, day.d - 1);
}

/**
 * True when a 03:30 America/Los_Angeles boundary has passed since `loadedAt` and the page has
 * been open at least 1 h (so a reload right after 03:30 can't loop). Missed windows (the iPad
 * was asleep) count: any boundary since load does.
 * @param {{ loadedAt: Date|number, now: Date|number }} input
 */
export function isNightlyReloadDue({ loadedAt, now }) {
  const a = new Date(loadedAt);
  const b = new Date(now);
  if (!Number.isFinite(a.getTime()) || !Number.isFinite(b.getTime())) return false;
  if (b.getTime() - a.getTime() < MIN_UPTIME_MS) return false;
  return reloadDay(b) > reloadDay(a);
}

// Fixed 9-step cycle within ±2 px: nine distinct offsets, including the center and the four
// corners, so static edges never sit on the same pixels for long.
const SHIFT_CYCLE = Object.freeze([
  [0, 0], [2, 1], [1, -2], [-1, 2], [-2, -1], [2, -2], [-2, 2], [1, 1], [-1, -1],
]);

/**
 * Translate offset for pixel-shift step `step` (any integer, cycles every 9 steps).
 * @returns {{ x: number, y: number }} pixels, each in [-2, 2]
 */
export function pixelShift(step) {
  const n = SHIFT_CYCLE.length;
  const i = Number.isInteger(step) ? ((step % n) + n) % n : 0;
  const [x, y] = SHIFT_CYCLE[i];
  return { x, y };
}
