import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_EXTRAS, validateExtras, delayLabel, leaveNow, relevantAdvisories, advisoryIndex,
  stationOutages, stepWalk, ADVISORY_ROTATE_MS, asOfSuffix,
} from '../../public/extras.js';

const T = (minutes, extra = {}) => ({ minutes, leaving: false, delayMinutes: 0, cancelled: false, ...extra });
const row = (...times) => ({ destination: 'Richmond', times });

// ---------- DEFAULT_EXTRAS / validateExtras ----------

test('DEFAULT_EXTRAS: advisories on, everything else off, frozen and valid', () => {
  assert.deepEqual({ ...DEFAULT_EXTRAS }, { advisories: true, elevators: false, bikes: false, walkMin: 0 });
  assert.ok(Object.isFrozen(DEFAULT_EXTRAS));
  assert.deepEqual(validateExtras(DEFAULT_EXTRAS), { ok: true, extras: { ...DEFAULT_EXTRAS } });
});

test('validateExtras accepts good values and returns a copy', () => {
  const x = { advisories: false, elevators: true, bikes: true, walkMin: 30 };
  const v = validateExtras(x);
  assert.deepEqual(v, { ok: true, extras: x });
  assert.notEqual(v.extras, x);
  assert.equal(validateExtras({ ...x, walkMin: 0 }).ok, true);
});

test('validateExtras rejects bad types, ranges, missing and unknown keys, and non-objects', () => {
  const { walkMin: _w, ...noWalk } = DEFAULT_EXTRAS;
  const bad = [
    { ...DEFAULT_EXTRAS, advisories: 'true' }, { ...DEFAULT_EXTRAS, elevators: 0 }, { ...DEFAULT_EXTRAS, bikes: null },
    { ...DEFAULT_EXTRAS, walkMin: -1 }, { ...DEFAULT_EXTRAS, walkMin: 31 }, { ...DEFAULT_EXTRAS, walkMin: 1.5 },
    { ...DEFAULT_EXTRAS, walkMin: '3' }, { ...DEFAULT_EXTRAS, walkMin: NaN },
    noWalk, { ...DEFAULT_EXTRAS, extra: true },
    null, undefined, [], 'x', 1, new Date(),
  ];
  for (const b of bad) assert.deepEqual(validateExtras(b), { ok: false }, String(JSON.stringify(b)));
});

// ---------- delayLabel ----------

test('delayLabel: shown only at 2 min or more, never for cancelled trains', () => {
  assert.equal(delayLabel(T(6, { delayMinutes: 0 })), null);
  assert.equal(delayLabel(T(6, { delayMinutes: 1 })), null);
  assert.equal(delayLabel(T(6, { delayMinutes: 2 })), '+2');
  assert.equal(delayLabel(T(6, { delayMinutes: 4 })), '+4');
  assert.equal(delayLabel(T(6, { delayMinutes: 12 })), '+12');
  assert.equal(delayLabel(T(6, { delayMinutes: 6, cancelled: true })), null);
  assert.equal(delayLabel(T(0, { leaving: true, delayMinutes: 3 })), '+3');
  for (const d of [NaN, Infinity, '5', null, undefined, -3]) assert.equal(delayLabel(T(6, { delayMinutes: d })), null, String(d));
  assert.equal(delayLabel(null), null);
  assert.equal(delayLabel(undefined), null);
});

// ---------- leaveNow ----------

test('leaveNow window: walk to walk + 1 inclusive', () => {
  const walk = 5;
  assert.equal(leaveNow(row(T(4)), walk), false, 'walk - 1');
  assert.equal(leaveNow(row(T(5)), walk), true, 'walk');
  assert.equal(leaveNow(row(T(6)), walk), true, 'walk + 1');
  assert.equal(leaveNow(row(T(7)), walk), false, 'walk + 2');
});

test('leaveNow ignores Leaving and cancelled trains, and is off at walk 0', () => {
  assert.equal(leaveNow(row(T(5, { cancelled: true })), 5), false);
  assert.equal(leaveNow(row(T(0, { leaving: true })), 1), false);
  assert.equal(leaveNow(row(T(1, { leaving: true })), 1), false);
  assert.equal(leaveNow(row(T(0)), 0), false);
  assert.equal(leaveNow(row(T(1)), 0), false);
  // Any of the row's times counts, not just the first.
  assert.equal(leaveNow(row(T(2), T(5, { cancelled: true }), T(6)), 5), true);
  assert.equal(leaveNow(row(T(2), T(14), T(30)), 5), false);
  // Delayed trains count by BART's minutes (already include the delay).
  assert.equal(leaveNow(row(T(5, { delayMinutes: 4 })), 5), true);
  assert.equal(leaveNow(row(T(1)), 1), true);
  assert.equal(leaveNow(row(T(31)), 30), true);
});

test('leaveNow tolerates bad input', () => {
  assert.equal(leaveNow(null, 5), false);
  assert.equal(leaveNow({}, 5), false);
  assert.equal(leaveNow(row(T(5)), '5'), false);
  assert.equal(leaveNow(row(T(5)), -5), false);
  assert.equal(leaveNow(row(null, T(5)), 5), true);
});

// ---------- relevantAdvisories ----------

const A = (id, station, text = `Advisory ${id}`) => ({ id, station, type: 'DELAY', text, posted: '' });

test('relevantAdvisories: system-wide ("BART" or empty) and ones naming the station', () => {
  const list = [
    A('1', 'BART'), A('2', ''), A('3', 'EMBR'), A('4', 'MONT'), A('5', 'mont, EMBR'),
    A('6', 'DALY SFIA MLBR'), A('7', 'bart'), A('8', undefined), A('9', 'EMBR;CIVC'),
  ];
  const ids = (abbr) => relevantAdvisories(list, abbr).map((a) => a.id);
  assert.deepEqual(ids('EMBR'), ['1', '2', '3', '5', '7', '8', '9']);
  assert.deepEqual(ids('MONT'), ['1', '2', '4', '5', '7', '8']);
  assert.deepEqual(ids('SFIA'), ['1', '2', '6', '7', '8']);
  assert.deepEqual(ids('ROCK'), ['1', '2', '7', '8']);
  // "EMBR" never matches inside a longer word.
  assert.deepEqual(relevantAdvisories([A('x', 'EMBRX')], 'EMBR'), []);
});

test('relevantAdvisories drops entries without text and tolerates bad input', () => {
  assert.deepEqual(relevantAdvisories([A('1', 'BART', ''), A('2', 'BART', '   '), { station: 'BART' }, null], 'EMBR'), []);
  assert.deepEqual(relevantAdvisories(null, 'EMBR'), []);
  assert.deepEqual(relevantAdvisories(undefined, 'EMBR'), []);
  // An unknown/invalid station still sees system-wide ones only.
  assert.deepEqual(relevantAdvisories([A('1', 'BART'), A('2', 'EMBR')], 'zz<').map((a) => a.id), ['1']);
});

// ---------- advisoryIndex ----------

test('advisoryIndex: 0 for zero or one advisory, then switches every 15 s', () => {
  assert.equal(ADVISORY_ROTATE_MS, 15_000);
  assert.equal(advisoryIndex(0, 123_456), 0);
  assert.equal(advisoryIndex(1, 123_456), 0);
  const base = 15_000 * 1200; // a multiple of 15 s × 2 and × 3
  assert.equal(advisoryIndex(2, base), 0);
  assert.equal(advisoryIndex(2, base + 14_999), 0);
  assert.equal(advisoryIndex(2, base + 15_000), 1);
  assert.equal(advisoryIndex(2, base + 29_999), 1);
  assert.equal(advisoryIndex(2, base + 30_000), 0);
  assert.deepEqual([0, 1, 2, 3].map((k) => advisoryIndex(3, base + k * 15_000)), [0, 1, 2, 0]);
  assert.equal(advisoryIndex(2, NaN), 0);
  assert.equal(advisoryIndex(NaN, base), 0);
});

// ---------- stationOutages ----------

test('stationOutages: texts of the outages at this station only', () => {
  const outages = [
    { station: 'DUBL', text: 'Station' },
    { station: 'MCAR', text: 'Station - Richmond/Bay Point' },
    { station: 'MCAR', text: ' Platform 2 ' },
    { station: null, text: 'Somewhere unmatched' },
    { station: 'MCAR', text: '' },
    null,
  ];
  assert.deepEqual(stationOutages(outages, 'MCAR'), ['Station - Richmond/Bay Point', 'Platform 2']);
  assert.deepEqual(stationOutages(outages, 'DUBL'), ['Station']);
  assert.deepEqual(stationOutages(outages, 'EMBR'), []);
  assert.deepEqual(stationOutages(outages, null), []);
  assert.deepEqual(stationOutages(undefined, 'MCAR'), []);
});

// ---------- stepWalk ----------

test('stepWalk: 1-minute steps clamped to 0–30', () => {
  assert.equal(stepWalk(0, 1), 1);
  assert.equal(stepWalk(5, -1), 4);
  assert.equal(stepWalk(0, -1), 0);
  assert.equal(stepWalk(30, 1), 30);
  assert.equal(stepWalk(29, 1), 30);
  assert.equal(stepWalk(1, -1), 0);
  assert.equal(stepWalk(undefined, 1), 1);
  assert.equal(stepWalk(2.5, 1), 1);
  assert.equal(stepWalk(5, NaN), 5);
});

// ---------- asOfSuffix ----------

test('asOfSuffix: " · as of <Pacific clock>" only for stale responses with a usable updatedAt', () => {
  const updatedAt = '2026-12-08T05:41:00.000Z'; // 9:41 PM Pacific
  assert.equal(asOfSuffix({ stale: true, updatedAt }), ' · as of 9:41 PM');
  assert.equal(asOfSuffix({ stale: false, updatedAt }), '');
  assert.equal(asOfSuffix({ updatedAt }), '');
  assert.equal(asOfSuffix({ stale: 'true', updatedAt }), '');
  assert.equal(asOfSuffix({ stale: true, updatedAt: 'nope' }), '');
  assert.equal(asOfSuffix({ stale: true }), '');
  assert.equal(asOfSuffix(null), '');
  assert.equal(asOfSuffix(undefined), '');
});
