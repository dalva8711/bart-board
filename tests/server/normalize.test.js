import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAdvisories, normalizeElevators, normalizeEtd, normalizeStations } from '../../server/normalize.js';
import { BartError } from '../../server/errors.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const load = (name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
const EMBR = { abbr: 'EMBR', name: 'Embarcadero' };

test('etd-embr: typed values, grouping and sorting', () => {
  const out = normalizeEtd(load('etd-embr.json'), EMBR);
  assert.deepEqual(out.station, EMBR);
  assert.ok(out.platforms.length >= 2);
  assert.deepEqual(out.platforms.map((p) => p.platform), [...out.platforms.map((p) => p.platform)].sort((a, b) => a - b));
  const raw = load('etd-embr.json').root.station[0].etd;
  const total = raw.reduce((n, e) => n + [].concat(e.estimate).length, 0);
  assert.equal(out.platforms.reduce((n, p) => n + p.departures.length, 0), total);
  for (const p of out.platforms) {
    assert.equal(typeof p.platform, 'number');
    assert.ok(Array.isArray(p.directions) && p.directions.length >= 1);
    for (let i = 0; i < p.departures.length; i++) {
      const d = p.departures[i];
      assert.equal(typeof d.minutes, 'number');
      assert.equal(typeof d.cars, 'number');
      for (const k of ['leaving', 'bikes', 'delayed', 'cancelled', 'limited']) assert.equal(typeof d[k], 'boolean');
      assert.equal(typeof d.delayMinutes, 'number');
      if (i > 0) assert.ok(p.departures[i - 1].minutes <= d.minutes);
    }
  }
  const daly = out.platforms.find((p) => p.platform === 1).departures.find((d) => d.destinationAbbr === 'DALY');
  assert.deepEqual(daly, {
    destination: 'Daly City', destinationAbbr: 'DALY', minutes: 6, leaving: false, cars: 6, line: 'BLUE',
    color: '#0099cc', bikes: true, delayMinutes: 0, delayed: false, cancelled: false, limited: false,
  });
});

test('delay seconds round to minutes and are not added to minutes', () => {
  const out = normalizeEtd(load('etd-embr.json'), EMBR);
  const antioch = out.platforms.flatMap((p) => p.departures).find((d) => d.destinationAbbr === 'ANTC' && d.minutes === 17);
  assert.equal(antioch.delayMinutes, 3); // 162 s
  assert.equal(antioch.delayed, true);
  const rich = out.platforms.flatMap((p) => p.departures).find((d) => d.destinationAbbr === 'RICH' && d.minutes === 15);
  assert.equal(rich.delayMinutes, 12); // 701 s
});

function rawWith(etd) {
  return { root: { station: [{ name: 'X', abbr: 'EMBR', etd }] } };
}
const est = (over) => ({ minutes: '5', platform: '2', direction: 'North', length: '8', color: 'RED', hexcolor: '#ff0000', bikeflag: '1', delay: '0', cancelflag: '0', ...over });

test('"Leaving" becomes minutes 0 + leaving true; single objects are wrapped', () => {
  const out = normalizeEtd(rawWith({ destination: 'Richmond', abbreviation: 'RICH', limited: '1', estimate: est({ minutes: 'Leaving', cancelflag: '1', bikeflag: '0' }) }), EMBR);
  assert.equal(out.platforms.length, 1);
  const [d] = out.platforms[0].departures;
  assert.equal(d.minutes, 0);
  assert.equal(d.leaving, true);
  assert.equal(d.limited, true);
  assert.equal(d.cancelled, true);
  assert.equal(d.bikes, false);
});

test('ties sort by destination; estimates with unparseable minutes are dropped, not invented', () => {
  const out = normalizeEtd(rawWith([
    { destination: 'Zed', abbreviation: 'ZZZZ', limited: '0', estimate: [est({ minutes: '3' })] },
    { destination: 'Alpha', abbreviation: 'AAAA', limited: '0', estimate: [est({ minutes: '3' }), est({ minutes: '??' })] },
  ]), EMBR);
  assert.deepEqual(out.platforms[0].departures.map((d) => d.destination), ['Alpha', 'Zed']);
});

test('etd-empty: no trains gives platforms []', () => {
  const out = normalizeEtd(load('etd-empty.json'), EMBR);
  assert.deepEqual(out, { station: EMBR, platforms: [] });
});

test('etd-error: throws a typed BartError', () => {
  assert.throws(() => normalizeEtd(load('etd-error.json'), EMBR), (e) => e instanceof BartError && e.code === 'bart_error');
});

test('response without a station throws bad_response', () => {
  assert.throws(() => normalizeEtd({ root: {} }, EMBR), (e) => e.code === 'bad_response');
});

test('stations: 50 entries, numeric lat/lon, sorted by name', () => {
  const list = normalizeStations(load('stations.json'));
  assert.equal(list.length, 50);
  for (const s of list) {
    assert.match(s.abbr, /^[A-Z0-9]{4}$/);
    assert.equal(typeof s.lat, 'number');
    assert.equal(typeof s.lon, 'number');
    assert.ok(Number.isFinite(s.lat) && Number.isFinite(s.lon));
  }
  assert.deepEqual(list[0], { abbr: '12TH', name: '12th St./Oakland City Center', city: 'Oakland', lat: 37.803768, lon: -122.27145 });
  const names = list.map((s) => s.name);
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
});

// --- Phase 6: advisories (bsa) ---
const bsaRaw = (bsa) => ({ root: { date: '12/08/2026', bsa, message: '' } });

test('bsa fixture: one advisory with typed fields and trimmed text', () => {
  const out = normalizeAdvisories(load('bsa.json'));
  assert.equal(out.length, 1);
  const [a] = out;
  assert.equal(a.id, '560');
  assert.equal(a.station, 'BART');
  assert.equal(a.type, 'DELAY');
  assert.equal(a.posted, 'Mon Dec 07 2026 07:36 PM PST');
  assert.ok(a.text.startsWith('Expect 30-minute delays'));
  assert.equal(a.text, a.text.trim());
  assert.deepEqual(Object.keys(a).sort(), ['id', 'posted', 'station', 'text', 'type']);
});

test('bsa-none ("No delays reported.") gives []', () => {
  assert.deepEqual(normalizeAdvisories(load('bsa-none.json')), []);
});

test('"No delays reported" matches case-insensitively, with or without the period', () => {
  for (const t of ['no delays reported', ' NO DELAYS REPORTED. ', 'No delays reported.\n']) {
    assert.deepEqual(normalizeAdvisories(bsaRaw([{ station: '', description: { '#cdata-section': t } }])), [], t);
  }
});

test('a single bsa object (not an array) and a plain-string description are handled', () => {
  const out = normalizeAdvisories(bsaRaw({ '@id': 7, station: ' EMBR ', type: 'EMERGENCY', description: '  Station closed.  ' }));
  assert.deepEqual(out, [{ id: '7', station: 'EMBR', type: 'EMERGENCY', text: 'Station closed.', posted: null }]);
});

test('missing bsa, empty array and empty descriptions give []', () => {
  assert.deepEqual(normalizeAdvisories(bsaRaw(undefined)), []);
  assert.deepEqual(normalizeAdvisories(bsaRaw([])), []);
  assert.deepEqual(normalizeAdvisories(bsaRaw([{ station: 'BART', description: { '#cdata-section': '   ' } }, { station: 'BART' }])), []);
});

test('missing optional fields become null; station defaults to ""', () => {
  const [a] = normalizeAdvisories(bsaRaw([{ description: { '#cdata-section': 'Delay.' }, posted: '' }]));
  assert.deepEqual(a, { id: null, station: '', type: null, text: 'Delay.', posted: null });
});

test('bsa: BART error body throws bart_error; no root throws bad_response', () => {
  assert.throws(() => normalizeAdvisories(load('etd-error.json')), (e) => e instanceof BartError && e.code === 'bart_error');
  assert.throws(() => normalizeAdvisories({}), (e) => e instanceof BartError && e.code === 'bad_response');
});

// --- Phase 6: elevator outages (elev) ---
const STATIONS = normalizeStations(load('stations.json'));
const elevRaw = (text) => bsaRaw([{ station: 'BART', type: 'ELEVATOR', description: { '#cdata-section': text } }]);

test('elev fixture: outages matched to station abbrs', () => {
  assert.deepEqual(normalizeElevators(load('elev.json'), STATIONS), [
    { station: 'DUBL', text: 'Station' },
    { station: 'MCAR', text: 'Station - Richmond/Bay Point' },
  ]);
});

test('elev: unknown abbr gives station null and keeps the whole item as text', () => {
  const out = normalizeElevators(elevRaw('There is 1 elevator out of service at this time: ZZZZ: Station'), STATIONS);
  assert.deepEqual(out, [{ station: null, text: 'ZZZZ: Station' }]);
});

test('elev: lower-case abbr is upper-cased; item without prefix has station null; empty items skipped', () => {
  const out = normalizeElevators(elevRaw('There are 2 elevators out of service at this time: embr: Street; ; Some platform elevator;'), STATIONS);
  assert.deepEqual(out, [{ station: 'EMBR', text: 'Street' }, { station: null, text: 'Some platform elevator' }]);
});

test('elev: falls back to the first colon when the intro wording changes', () => {
  const out = normalizeElevators(elevRaw('Elevators out: 12TH: Platform; DUBL: Station'), STATIONS);
  assert.deepEqual(out, [{ station: '12TH', text: 'Platform' }, { station: 'DUBL', text: 'Station' }]);
});

test('elev: no outages, empty description, or missing bsa give []', () => {
  assert.deepEqual(normalizeElevators(elevRaw('There are no elevators out of service at this time.'), STATIONS), []);
  assert.deepEqual(normalizeElevators(elevRaw('There are no elevators out of service at this time:'), STATIONS), []);
  assert.deepEqual(normalizeElevators(elevRaw(''), STATIONS), []);
  assert.deepEqual(normalizeElevators(bsaRaw(undefined), STATIONS), []);
});

test('elev: BART error body throws bart_error', () => {
  assert.throws(() => normalizeElevators(load('etd-error.json'), STATIONS), (e) => e instanceof BartError && e.code === 'bart_error');
});
