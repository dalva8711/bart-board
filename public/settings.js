// Pure settings logic: no DOM. Storage is passed in, so node --test can run it.
// Contract: docs/phases/PHASE-3.md, "Settings object (v1)"; docs/phases/PHASE-4.md, "Settings:
// theme key" (optional on input, always in output); docs/phases/VERCEL-PREP.md (localStorage only,
// stored record is { settings }).
import { DEFAULT_THEME, THEME_MODES, validateTheme, isPlainObject } from './theme.js';
import { DEFAULT_EXTRAS, validateExtras } from './extras.js';

export const STORAGE_KEY = 'bartBoard.settings.v1';

// The storage key stays v1: records saved before Phase 4 have no `theme` (and before Phase 6 no
// `extras`) and still load.
export const DEFAULTS = Object.freeze({
  station: 'EMBR', platform: null, direction: null, timesPerRow: 3, theme: DEFAULT_THEME, extras: DEFAULT_EXTRAS,
});

const REQUIRED = ['station', 'platform', 'direction', 'timesPerRow'];
const OPTIONAL = ['theme', 'extras'];
const STATION_RE = /^[A-Z0-9]{4}$/;
const DIRECTIONS = ['North', 'South'];
const TIMES = [2, 3];

/**
 * Shape check only (no station-list check: an unknown station shows "Unknown station").
 * The four original keys are required; `theme` and `extras` are optional (missing → DEFAULT_THEME /
 * DEFAULT_EXTRAS, present → validated strictly). Unknown keys are rejected. The output always
 * includes both.
 * @returns {{ ok: true, settings: object } | { ok: false }}
 */
export function validate(obj) {
  if (!isPlainObject(obj)) return { ok: false };
  const keys = Object.keys(obj);
  if (!REQUIRED.every((k) => keys.includes(k))) return { ok: false };
  if (!keys.every((k) => REQUIRED.includes(k) || OPTIONAL.includes(k))) return { ok: false };
  const { station, platform, direction, timesPerRow } = obj;
  if (typeof station !== 'string' || !STATION_RE.test(station)) return { ok: false };
  if (platform !== null && !(Number.isInteger(platform) && platform >= 1 && platform <= 9)) return { ok: false };
  if (direction !== null && !DIRECTIONS.includes(direction)) return { ok: false };
  if (!TIMES.includes(timesPerRow)) return { ok: false };
  let theme = { ...DEFAULT_THEME };
  if (Object.hasOwn(obj, 'theme')) {
    const t = validateTheme(obj.theme);
    if (!t.ok) return { ok: false };
    theme = t.theme;
  }
  let extras = { ...DEFAULT_EXTRAS };
  if (Object.hasOwn(obj, 'extras')) {
    const e = validateExtras(obj.extras);
    if (!e.ok) return { ok: false };
    extras = e.extras;
  }
  return { ok: true, settings: { station, platform, direction, timesPerRow, theme, extras } };
}

/**
 * Page-load-only overrides from the query string. Invalid platform/dir/times are dropped.
 * The station is passed through trimmed and upper-cased (if non-empty), valid or not, so the
 * board can still show "Unknown station".
 * @param {string} search e.g. location.search
 * `?theme=sun|light|dark|schedule|system` sets `themeMode` (only theme.mode is overridden).
 * @returns {{ station?: string, platform?: number, direction?: string, timesPerRow?: number, themeMode?: string }}
 */
export function parseUrlOverrides(search) {
  let params;
  try {
    params = new URLSearchParams(search ?? '');
  } catch {
    return {};
  }
  const out = {};
  const station = params.get('station')?.trim();
  if (station) out.station = station.toUpperCase();
  const platform = params.get('platform')?.trim();
  if (platform && /^[1-9]$/.test(platform)) out.platform = Number(platform);
  const dir = params.get('dir')?.trim().toLowerCase();
  if (dir === 'north') out.direction = 'North';
  else if (dir === 'south') out.direction = 'South';
  const times = params.get('times')?.trim();
  if (times === '2' || times === '3') out.timesPerRow = Number(times);
  const mode = params.get('theme')?.trim().toLowerCase();
  if (mode && THEME_MODES.includes(mode)) out.themeMode = mode;
  return out;
}

/**
 * Reads the stored record and returns { settings }. Older records ({ settings, savedAt, pending },
 * from when settings were mirrored on the server) still load; the extra fields are ignored.
 * Returns null if missing, invalid, or if storage throws (private mode, disabled storage).
 * @returns {{ settings: object } | null}
 */
export function loadLocal(storage) {
  let raw;
  try {
    raw = storage?.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  let rec;
  try {
    rec = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(rec)) return null;
  const v = validate(rec.settings);
  return v.ok ? { settings: v.settings } : null;
}

/** Writes { settings }. Returns false (never throws) if storage is unavailable or full. */
export function saveLocal(storage, rec) {
  try {
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, JSON.stringify({ settings: rec.settings }));
    return true;
  } catch {
    return false;
  }
}

/**
 * What the board shows: defaults < saved < URL overrides.
 * The filter is one unit: if the URL sets platform or dir, the saved filter is ignored; if the
 * URL picks a different station, the saved filter is dropped (platform numbers differ).
 * A URL `themeMode` replaces theme.mode only; the schedule times and nightDim stay saved ones.
 */
export function effective(saved, overrides = {}) {
  const base = { ...DEFAULTS, ...(saved ?? {}) };
  const o = overrides ?? {};
  const out = { ...base };
  if (o.station !== undefined) out.station = o.station;
  if (o.timesPerRow !== undefined) out.timesPerRow = o.timesPerRow;
  out.theme = { ...(base.theme ?? DEFAULT_THEME) };
  if (o.themeMode !== undefined) out.theme.mode = o.themeMode;
  out.extras = { ...(base.extras ?? DEFAULT_EXTRAS) };
  const urlFilter = o.platform !== undefined || o.direction !== undefined;
  if (urlFilter || out.station !== base.station) {
    out.platform = o.platform ?? null;
    out.direction = o.direction ?? null;
  }
  return out;
}

/** Lower-case, accents stripped: "Bay Fair" and "bäy fáir" compare equal. */
export function fold(s) {
  return String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/** Station search over name, abbreviation and city, ignoring case and accents. */
export function matchStation(station, query) {
  const q = fold(query).trim();
  if (!q) return true;
  return [station?.name, station?.abbr, station?.city].some((f) => fold(f).includes(q));
}
