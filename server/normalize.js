import { BartError } from './errors.js';

const asArray = (v) => (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]);
const flag = (v) => v === true || v === 1 || v === '1';

function toInt(v) {
  if (typeof v === 'string' && v.trim() === '') return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : NaN;
}

/** Throws BartError('bart_error') if BART returned an HTTP-200 error body. */
function assertNoError(raw) {
  const err = raw?.root?.message?.error;
  if (err) {
    const first = asArray(err)[0];
    throw new BartError('bart_error', { detail: typeof first?.text === 'string' ? first.text : undefined });
  }
}

/**
 * Normalizes a raw BART etd response.
 * @param {object} raw parsed BART JSON
 * @param {{ abbr: string, name: string }} station from the station list
 * @returns {{ station: {abbr: string, name: string}, platforms: object[] }}
 */
export function normalizeEtd(raw, station) {
  assertNoError(raw);
  const st = asArray(raw?.root?.station)[0];
  if (!st) throw new BartError('bad_response', { detail: 'no station in etd response' });

  const byPlatform = new Map();
  for (const etd of asArray(st.etd)) {
    for (const est of asArray(etd.estimate)) {
      const leaving = typeof est.minutes === 'string' && est.minutes.trim().toLowerCase() === 'leaving';
      const minutes = leaving ? 0 : toInt(est.minutes);
      const platform = toInt(est.platform);
      if (Number.isNaN(minutes) || Number.isNaN(platform)) continue; // never invent values
      const delaySeconds = Number(est.delay);
      const delayMinutes = Number.isFinite(delaySeconds) ? Math.round(delaySeconds / 60) : 0;
      const cars = toInt(est.length);

      let group = byPlatform.get(platform);
      if (!group) {
        group = { platform, directions: [], departures: [] };
        byPlatform.set(platform, group);
      }
      if (typeof est.direction === 'string' && est.direction && !group.directions.includes(est.direction)) {
        group.directions.push(est.direction);
      }
      group.departures.push({
        destination: etd.destination ?? '',
        destinationAbbr: etd.abbreviation ?? '',
        minutes,
        leaving,
        cars: Number.isNaN(cars) ? null : cars,
        line: est.color ?? null,
        color: est.hexcolor ?? null,
        bikes: flag(est.bikeflag),
        delayMinutes,
        delayed: delayMinutes > 0,
        cancelled: flag(est.cancelflag),
        limited: flag(etd.limited),
      });
    }
  }

  const platforms = [...byPlatform.values()].sort((a, b) => a.platform - b.platform);
  for (const p of platforms) {
    p.departures.sort((a, b) => a.minutes - b.minutes || a.destination.localeCompare(b.destination));
  }
  return { station: { abbr: station.abbr, name: station.name }, platforms };
}

/**
 * Normalizes a raw BART station list, sorted by name.
 * @returns {{ abbr: string, name: string, city: string, lat: number, lon: number }[]}
 */
export function normalizeStations(raw) {
  assertNoError(raw);
  const list = asArray(raw?.root?.stations?.station);
  if (list.length === 0) throw new BartError('bad_response', { detail: 'empty station list' });
  return list
    .map((s) => ({
      abbr: String(s.abbr).toUpperCase(),
      name: s.name,
      city: s.city ?? '',
      lat: Number(s.gtfs_latitude),
      lon: Number(s.gtfs_longitude),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
