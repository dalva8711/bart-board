const KEYS = ['station', 'platform', 'direction', 'timesPerRow'];
const OPTIONAL_KEYS = ['theme'];
const STATION_RE = /^[A-Z0-9]{4}$/;
const DIRECTIONS = new Set(['North', 'South']);

const THEME_KEYS = ['mode', 'darkFrom', 'darkTo', 'nightDim'];
const THEME_MODES = new Set(['sun', 'light', 'dark', 'schedule', 'system']);
const TIME_RE = /^([01]\d|2[0-3]):(00|30)$/; // 24 h, 30-minute steps

/** Used when a stored or sent copy has no theme (saved before Phase 4). */
export const DEFAULT_THEME = Object.freeze({ mode: 'sun', darkFrom: '19:00', darkTo: '07:00', nightDim: false });

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function hasExactly(obj, keys) {
  const own = Object.keys(obj);
  return own.length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
}

/**
 * Validates the `theme` sub-object: exactly mode, darkFrom, darkTo, nightDim.
 * @returns {{ mode: string, darkFrom: string, darkTo: string, nightDim: boolean } | null} a fresh copy, or null if invalid
 */
export function validateTheme(theme) {
  if (!isPlainObject(theme) || !hasExactly(theme, THEME_KEYS)) return null;
  const { mode, darkFrom, darkTo, nightDim } = theme;
  if (!THEME_MODES.has(mode)) return null;
  if (typeof darkFrom !== 'string' || !TIME_RE.test(darkFrom)) return null;
  if (typeof darkTo !== 'string' || !TIME_RE.test(darkTo)) return null;
  if (darkFrom === darkTo) return null;
  if (typeof nightDim !== 'boolean') return null;
  return { mode, darkFrom, darkTo, nightDim };
}

/**
 * Validates a settings object. The four v1 keys are required; `theme` is optional (missing →
 * DEFAULT_THEME, so copies saved before Phase 4 still load); any other key is rejected.
 * @param {unknown} body
 * @param {Iterable<string>} stationAbbrs  known station abbreviations (upper case)
 * @returns {{ ok: true, settings: { station: string, platform: number|null, direction: 'North'|'South'|null, timesPerRow: 2|3, theme: object } } | { ok: false }}
 */
export function validateSettings(body, stationAbbrs) {
  if (!isPlainObject(body)) return { ok: false };
  const keys = Object.keys(body);
  if (!KEYS.every((k) => Object.hasOwn(body, k))) return { ok: false };
  if (!keys.every((k) => KEYS.includes(k) || OPTIONAL_KEYS.includes(k))) return { ok: false };

  const { station, platform, direction, timesPerRow } = body;
  if (typeof station !== 'string') return { ok: false };
  const abbr = station.toUpperCase();
  if (!STATION_RE.test(abbr)) return { ok: false };
  const known = stationAbbrs instanceof Set ? stationAbbrs : new Set(stationAbbrs);
  if (!known.has(abbr)) return { ok: false };

  if (platform !== null && !(Number.isInteger(platform) && platform >= 1 && platform <= 9)) return { ok: false };
  if (direction !== null && !DIRECTIONS.has(direction)) return { ok: false };
  if (timesPerRow !== 2 && timesPerRow !== 3) return { ok: false };

  const theme = Object.hasOwn(body, 'theme') ? validateTheme(body.theme) : { ...DEFAULT_THEME };
  if (!theme) return { ok: false };

  return { ok: true, settings: { station: abbr, platform, direction, timesPerRow, theme } };
}
