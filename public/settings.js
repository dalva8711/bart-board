// Pure settings logic: no DOM. Storage is passed in, so node --test can run it.
// Contract: docs/phases/PHASE-3.md, "Settings object (v1)" and "Client: where settings come from";
// docs/phases/PHASE-4.md, "Settings: theme key" (optional on input, always in output).
import { DEFAULT_THEME, THEME_MODES, validateTheme, isPlainObject } from './theme.js';

export const STORAGE_KEY = 'bartBoard.settings.v1';

// The storage key stays v1: records saved before Phase 4 have no `theme` and still load.
export const DEFAULTS = Object.freeze({
  station: 'EMBR', platform: null, direction: null, timesPerRow: 3, theme: DEFAULT_THEME,
});

const REQUIRED = ['station', 'platform', 'direction', 'timesPerRow'];
const OPTIONAL = ['theme'];
const STATION_RE = /^[A-Z0-9]{4}$/;
const DIRECTIONS = ['North', 'South'];
const TIMES = [2, 3];

/**
 * Same rules as the server's validateSettings, minus the station-list check.
 * The four original keys are required; `theme` is optional (missing → DEFAULT_THEME, present →
 * validated strictly). Unknown keys are rejected. The output always includes `theme`.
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
  return { ok: true, settings: { station, platform, direction, timesPerRow, theme } };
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

const isIso = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));

/**
 * Reads { settings, savedAt, pending } from storage. Returns null if missing, invalid, or if
 * storage throws (private mode, disabled storage).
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
  if (!v.ok) return null;
  return { settings: v.settings, savedAt: isIso(rec.savedAt) ? rec.savedAt : null, pending: rec.pending === true };
}

/** Writes the record. Returns false (never throws) if storage is unavailable or full. */
export function saveLocal(storage, rec) {
  try {
    if (!storage) return false;
    storage.setItem(STORAGE_KEY, JSON.stringify({
      settings: rec.settings,
      savedAt: rec.savedAt ?? null,
      pending: rec.pending === true,
    }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Decides what to do once GET /api/settings has answered (or failed).
 * Only server-assigned savedAt values are compared, so a wrong iPad clock can't make an old
 * setting win.
 * @param {{ settings, savedAt, pending } | null} local from loadLocal
 * @param {{ settings, savedAt } | null} server the GET body, or null if the server was unreachable
 * @returns {{ action: 'adopt', settings: object, savedAt: string|null }
 *         | { action: 'push', settings: object }
 *         | { action: 'keep', retry: boolean }}
 */
export function resolveStartup(local, server) {
  if (!server) return { action: 'keep', retry: true };
  const v = validate(server.settings);
  const serverCopy = v.ok ? { settings: v.settings, savedAt: isIso(server.savedAt) ? server.savedAt : null } : null;

  if (!local) {
    return serverCopy ? { action: 'adopt', ...serverCopy } : { action: 'keep', retry: false };
  }
  if (local.pending) return { action: 'push', settings: local.settings };
  if (serverCopy?.savedAt && (!local.savedAt || Date.parse(serverCopy.savedAt) > Date.parse(local.savedAt))) {
    return { action: 'adopt', ...serverCopy };
  }
  return { action: 'keep', retry: false };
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
