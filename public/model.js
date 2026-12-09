// Pure board logic: no DOM, so node --test can import it.

export const FRESH_MS = 60_000;
export const DIM_MS = 3 * 60_000;
export const NODATA_MS = 10 * 60_000;

const HEX_RE = /^#[0-9a-f]{6}$/;

/** Returns the color if it is a plain 6-digit hex like "#00aeef", otherwise null. */
export function safeColor(hex) {
  if (typeof hex !== 'string') return null;
  const c = hex.trim().toLowerCase();
  return HEX_RE.test(c) ? c : null;
}

/** "Leaving" or "3 min", straight from the payload; never adjusted. */
export function formatTime(dep) {
  if (dep?.leaving) return 'Leaving';
  return `${dep?.minutes} min`;
}

const sortKey = (dep) => (dep.leaving ? 0 : dep.minutes);

/**
 * Groups each platform's departures into one row per destination + line color.
 * @param {object[]} platforms from /api/departures
 * @param {number} timesPerRow how many trains to keep per row
 * @returns {{ platform: number, directions: string[], rows: {
 *   destination: string, color: string|null,
 *   times: { minutes: number, leaving: boolean, delayMinutes: number, cancelled: boolean }[],
 *   cars: number|null, bikes: boolean }[] }[]}
 * A row's `cars` and `bikes` come from its first (earliest) train.
 */
export function buildRows(platforms, timesPerRow = 3) {
  if (!Array.isArray(platforms)) return [];
  const out = [];
  for (const p of platforms) {
    const groups = new Map();
    const deps = Array.isArray(p?.departures) ? [...p.departures] : [];
    deps.sort((a, b) => sortKey(a) - sortKey(b));
    for (const d of deps) {
      if (typeof d?.minutes !== 'number' || !Number.isFinite(d.minutes)) continue;
      const destination = typeof d.destination === 'string' ? d.destination : '';
      const color = safeColor(d.color);
      const key = `${destination}\u0000${color ?? d.line ?? ''}`;
      let row = groups.get(key);
      if (!row) {
        row = { destination, color, times: [], cars: Number.isInteger(d.cars) ? d.cars : null, bikes: d.bikes === true };
        groups.set(key, row);
      }
      if (row.times.length < timesPerRow) {
        row.times.push({
          minutes: d.minutes,
          leaving: d.leaving === true,
          delayMinutes: typeof d.delayMinutes === 'number' && Number.isFinite(d.delayMinutes) ? d.delayMinutes : 0,
          cancelled: d.cancelled === true,
        });
      }
    }
    const rows = [...groups.values()].sort(
      (a, b) => sortKey(a.times[0]) - sortKey(b.times[0]) || a.destination.localeCompare(b.destination),
    );
    if (rows.length === 0) continue;
    out.push({
      platform: p.platform,
      directions: Array.isArray(p.directions) ? p.directions.filter((x) => typeof x === 'string') : [],
      rows,
    });
  }
  return out.sort((a, b) => a.platform - b.platform);
}

/**
 * Age of the data in ms, independent of the client's clock offset:
 * (serverTime - updatedAt) measured on the server, plus (now - receivedAt) measured on the client.
 * Returns Infinity if the payload's timestamps are unusable.
 */
export function dataAgeMs(payload, receivedAt, now) {
  const server = Date.parse(payload?.serverTime);
  const updated = Date.parse(payload?.updatedAt);
  if (!Number.isFinite(server) || !Number.isFinite(updated)) return Infinity;
  return Math.max(0, server - updated) + Math.max(0, now - receivedAt);
}

/**
 * @param {{ ageMs: number, stale: boolean, reachable: boolean }} input
 * @returns {{ level: 'fresh'|'stale'|'offline', dim: boolean, noData: boolean }}
 */
export function freshness({ ageMs, stale, reachable }) {
  const age = Number.isFinite(ageMs) ? ageMs : Infinity;
  let level;
  if (!reachable) level = 'offline';
  else if (stale || age >= FRESH_MS) level = 'stale';
  else level = 'fresh';
  return { level, dim: age >= DIM_MS, noData: age >= NODATA_MS };
}

/** "12 s", "2 min", "1 h". */
export function formatAge(ms) {
  const s = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h`;
}

const clockFmt = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'America/Los_Angeles',
});

/** "9:41 PM" in Bay Area time. Normalizes the narrow no-break space some engines emit. */
export function formatClock(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return clockFmt.format(d).replace(/\s/g, ' ');
}

/**
 * Keeps only the platforms the settings ask for. `platform` matches the platform number,
 * `direction` must be one of the platform's `directions`; null means no restriction. Both set
 * means both must match.
 * @param {object[]} platforms from /api/departures
 * @param {{ platform?: number|null, direction?: string|null }} filter
 */
export function filterPlatforms(platforms, { platform = null, direction = null } = {}) {
  if (!Array.isArray(platforms)) return [];
  return platforms.filter((p) => {
    if (platform != null && p?.platform !== platform) return false;
    if (direction != null && !(Array.isArray(p?.directions) && p.directions.includes(direction))) return false;
    return true;
  });
}
