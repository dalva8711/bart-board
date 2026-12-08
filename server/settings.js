const KEYS = ['station', 'platform', 'direction', 'timesPerRow'];
const STATION_RE = /^[A-Z0-9]{4}$/;
const DIRECTIONS = new Set(['North', 'South']);

function isPlainObject(v) {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Validates a settings object (v1). All four keys are required; unknown keys are rejected.
 * @param {unknown} body
 * @param {Iterable<string>} stationAbbrs  known station abbreviations (upper case)
 * @returns {{ ok: true, settings: { station: string, platform: number|null, direction: 'North'|'South'|null, timesPerRow: 2|3 } } | { ok: false }}
 */
export function validateSettings(body, stationAbbrs) {
  if (!isPlainObject(body)) return { ok: false };
  const keys = Object.keys(body);
  if (keys.length !== KEYS.length || !KEYS.every((k) => Object.hasOwn(body, k))) return { ok: false };

  const { station, platform, direction, timesPerRow } = body;
  if (typeof station !== 'string') return { ok: false };
  const abbr = station.toUpperCase();
  if (!STATION_RE.test(abbr)) return { ok: false };
  const known = stationAbbrs instanceof Set ? stationAbbrs : new Set(stationAbbrs);
  if (!known.has(abbr)) return { ok: false };

  if (platform !== null && !(Number.isInteger(platform) && platform >= 1 && platform <= 9)) return { ok: false };
  if (direction !== null && !DIRECTIONS.has(direction)) return { ok: false };
  if (timesPerRow !== 2 && timesPerRow !== 3) return { ok: false };

  return { ok: true, settings: { station: abbr, platform, direction, timesPerRow } };
}
