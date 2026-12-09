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

/** Text of a BART CDATA field (`{"#cdata-section": "..."}`) or a plain string, trimmed; '' otherwise. */
function cdata(v) {
  const s = typeof v === 'string' ? v : v?.['#cdata-section'];
  return typeof s === 'string' ? s.trim() : '';
}

const optString = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const NO_DELAYS_RE = /^no delays reported\.?$/i;

/**
 * Normalizes a raw BART `bsa.aspx?cmd=bsa` response. BART's "No delays reported." placeholder,
 * a missing `bsa` and entries with empty text all mean no advisory, so they never appear in the list.
 * @param {object} raw parsed BART JSON
 * @returns {{ id: string|null, station: string, type: string|null, text: string, posted: string|null }[]}
 */
export function normalizeAdvisories(raw) {
  assertNoError(raw);
  if (!raw?.root) throw new BartError('bad_response', { detail: 'no root in bsa response' });
  const out = [];
  for (const entry of asArray(raw.root.bsa)) {
    const text = cdata(entry?.description);
    if (!text || NO_DELAYS_RE.test(text)) continue;
    const id = entry['@id'];
    out.push({
      id: id === undefined || id === null || String(id).trim() === '' ? null : String(id).trim(),
      station: typeof entry.station === 'string' ? entry.station.trim() : '',
      type: optString(entry.type),
      text,
      posted: optString(entry.posted),
    });
  }
  return out;
}

const OUTAGE_ITEM_RE = /^([A-Za-z0-9]{4})\s*:\s*([\s\S]*)$/;

/**
 * Normalizes a raw BART `bsa.aspx?cmd=elev` response. The description reads like
 * "There are 2 elevators out of service at this time: DUBL: Station; MCAR: Station - Richmond/Bay Point":
 * the list after "at this time:" (else after the first colon) holds `;`-separated "ABBR: location" items.
 * `station` is set only when ABBR is in the station list; otherwise it is null and `text` keeps the whole
 * item so nothing BART said is lost. No list (e.g. "There are no elevators out of service ...") gives [].
 * @param {object} raw parsed BART JSON
 * @param {{ abbr: string }[]} stations from the station list
 * @returns {{ station: string|null, text: string }[]}
 */
export function normalizeElevators(raw, stations) {
  assertNoError(raw);
  if (!raw?.root) throw new BartError('bad_response', { detail: 'no root in elev response' });
  const known = new Set(asArray(stations).map((s) => String(s?.abbr ?? '').toUpperCase()));
  const out = [];
  for (const entry of asArray(raw.root.bsa)) {
    const desc = cdata(entry?.description);
    const intro = /at this time\s*:/i.exec(desc);
    const start = intro ? intro.index + intro[0].length : desc.indexOf(':') + 1;
    if (start <= 0) continue; // no colon: no list of outages
    for (const part of desc.slice(start).split(';')) {
      const item = part.trim();
      if (!item) continue; // never invent entries
      const m = OUTAGE_ITEM_RE.exec(item);
      const abbr = m?.[1].toUpperCase();
      if (m && known.has(abbr)) out.push({ station: abbr, text: m[2].trim() });
      else out.push({ station: null, text: item });
    }
  }
  return out;
}
