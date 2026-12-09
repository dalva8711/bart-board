import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeEtd } from '../../server/normalize.js';
import {
  buildRows, formatTime, safeColor, dataAgeMs, freshness, formatAge, formatClock,
} from '../../public/model.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const load = (name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
const EMBR = { abbr: 'EMBR', name: 'Embarcadero' };

const dep = (destination, minutes, extra = {}) => ({
  destination, minutes, leaving: false, cars: 8, line: 'RED', color: '#ff0000', ...extra,
});

test('EMBR fixture: 2 platforms, 5 rows, sorted by first train, times straight from the payload', () => {
  const { platforms } = normalizeEtd(load('etd-embr.json'), EMBR);
  const out = buildRows(platforms);
  assert.deepEqual(out.map((p) => p.platform), [1, 2]);
  assert.deepEqual(out[0].directions, ['South']);
  assert.deepEqual(out[1].directions, ['North']);
  assert.equal(out.reduce((n, p) => n + p.rows.length, 0), 5);

  const summary = (p) => p.rows.map((r) => [r.destination, r.color, r.times.map((t) => t.minutes), r.cars]);
  assert.deepEqual(summary(out[0]), [
    ['Daly City', '#0099cc', [6, 25, 45], 6],
    ['SFO/Millbrae', '#ffff33', [14, 36, 54], 9],
  ]);
  assert.deepEqual(summary(out[1]), [
    ['Dublin/Pleasanton', '#0099cc', [3, 20, 44], 6],
    ['Richmond', '#ff0000', [15, 25], 5],
    ['Antioch', '#ffff33', [17, 34, 54], 9],
  ]);
  for (const p of out) for (const r of p.rows) for (const t of r.times) assert.equal(t.leaving, false);
});

test('Leaving sorts first and formats as "Leaving"', () => {
  const out = buildRows([{ platform: 1, directions: ['North'], departures: [
    dep('Richmond', 5), dep('Antioch', 0, { leaving: true, color: '#ffff33' }),
  ] }]);
  assert.equal(out[0].rows[0].destination, 'Antioch');
  assert.deepEqual(out[0].rows[0].times[0], { minutes: 0, leaving: true, delayMinutes: 0, cancelled: false });
  assert.equal(formatTime(out[0].rows[0].times[0]), 'Leaving');
  assert.equal(formatTime({ minutes: 3, leaving: false }), '3 min');
});

test('times carry delayMinutes (finite number, else 0) and cancelled (boolean)', () => {
  const out = buildRows([{ platform: 1, directions: [], departures: [
    dep('Richmond', 6, { delayMinutes: 4 }),
    dep('Richmond', 18, { cancelled: true, delayMinutes: 0 }),
    dep('Richmond', 30, { delayMinutes: 'x', cancelled: 'yes' }),
    dep('Richmond', 40, { delayMinutes: NaN }),
  ] }], 4);
  assert.deepEqual(out[0].rows[0].times, [
    { minutes: 6, leaving: false, delayMinutes: 4, cancelled: false },
    { minutes: 18, leaving: false, delayMinutes: 0, cancelled: true },
    { minutes: 30, leaving: false, delayMinutes: 0, cancelled: false },
    { minutes: 40, leaving: false, delayMinutes: 0, cancelled: false },
  ]);
});

test('row bikes comes from its first (earliest) train and is true only for bikes === true', () => {
  const out = buildRows([{ platform: 1, directions: [], departures: [
    dep('Richmond', 12, { bikes: false }),
    dep('Richmond', 3, { bikes: true }),
    dep('Antioch', 2, { bikes: false, color: '#ffff33' }),
    dep('Antioch', 9, { bikes: true, color: '#ffff33' }),
    dep('Daly City', 5, { bikes: 'true', color: '#0099cc' }),
  ] }]);
  const byDest = Object.fromEntries(out[0].rows.map((r) => [r.destination, r.bikes]));
  assert.deepEqual(byDest, { Antioch: false, Richmond: true, 'Daly City': false });
});

test('EMBR fixture: delay and bikes fields pass through from the normalized payload', () => {
  const { platforms } = normalizeEtd(load('etd-embr.json'), EMBR);
  const out = buildRows(platforms);
  for (const p of out) {
    for (const r of p.rows) {
      assert.equal(typeof r.bikes, 'boolean');
      for (const t of r.times) {
        assert.ok(Number.isFinite(t.delayMinutes));
        assert.equal(typeof t.cancelled, 'boolean');
      }
    }
  }
  assert.ok(out.some((p) => p.rows.some((r) => r.times.some((t) => t.delayMinutes >= 2))), 'fixture has a delay');
});

test('caps times per row (default 3, configurable)', () => {
  const p = [{ platform: 1, directions: [], departures: [1, 9, 4, 20, 30].map((m) => dep('Richmond', m)) }];
  assert.deepEqual(buildRows(p)[0].rows[0].times.map((t) => t.minutes), [1, 4, 9]);
  assert.deepEqual(buildRows(p, 2)[0].rows[0].times.map((t) => t.minutes), [1, 4]);
});

test('two lines to one destination give two rows; cars come from the next train', () => {
  const out = buildRows([{ platform: 3, directions: ['South'], departures: [
    dep('Daly City', 4, { color: '#0099cc', line: 'BLUE', cars: 6 }),
    dep('Daly City', 2, { color: '#4db848', line: 'GREEN', cars: 10 }),
    dep('Daly City', 12, { color: '#0099cc', line: 'BLUE', cars: 9 }),
  ] }]);
  assert.equal(out[0].rows.length, 2);
  assert.deepEqual(out[0].rows.map((r) => [r.color, r.times.map((t) => t.minutes), r.cars]), [
    ['#4db848', [2], 10],
    ['#0099cc', [4, 12], 6],
  ]);
});

test('platforms sorted by number; empty input gives no platforms; unknown cars is null', () => {
  const out = buildRows([
    { platform: 4, directions: [], departures: [dep('A', 1, { cars: null })] },
    { platform: 2, directions: [], departures: [dep('B', 1)] },
  ]);
  assert.deepEqual(out.map((p) => p.platform), [2, 4]);
  assert.equal(out[1].rows[0].cars, null);
  assert.deepEqual(buildRows([]), []);
  assert.deepEqual(buildRows(undefined), []);
});

test('safeColor accepts only #rrggbb', () => {
  assert.equal(safeColor('#00aeef'), '#00aeef');
  assert.equal(safeColor('#00AEEF'), '#00aeef');
  for (const bad of ['red;x:y', 'red', '#fff', '#00aeef;background:url(x)', 'url(#00aeef)', '', null, undefined, 42]) {
    assert.equal(safeColor(bad), null, String(bad));
  }
  const out = buildRows([{ platform: 1, directions: [], departures: [dep('X', 1, { color: 'red;x:y' })] }]);
  assert.equal(out[0].rows[0].color, null);
});

test('dataAgeMs uses server-measured age plus client elapsed time, even with a skewed client clock', () => {
  const payload = { updatedAt: '2026-12-07T21:41:00.000Z', serverTime: '2026-12-07T21:41:05.000Z' };
  // Client clock is 2 hours ahead of the server: absolute client time must not matter.
  const skew = 2 * 60 * 60 * 1000;
  const receivedAt = Date.parse('2026-12-07T21:41:05.000Z') + skew;
  assert.equal(dataAgeMs(payload, receivedAt, receivedAt), 5_000);
  assert.equal(dataAgeMs(payload, receivedAt, receivedAt + 10_000), 15_000);
  // Client clock behind the server by an hour: same answer.
  const behind = Date.parse('2026-12-07T20:41:05.000Z');
  assert.equal(dataAgeMs(payload, behind, behind + 10_000), 15_000);
  assert.equal(dataAgeMs({}, 0, 0), Infinity);
});

test('freshness thresholds: 59/60 s, 3 min, 10 min; offline wins', () => {
  const ok = { stale: false, reachable: true };
  assert.deepEqual(freshness({ ...ok, ageMs: 59_999 }), { level: 'fresh', dim: false, noData: false });
  assert.deepEqual(freshness({ ...ok, ageMs: 59_000 }), { level: 'fresh', dim: false, noData: false });
  assert.deepEqual(freshness({ ...ok, ageMs: 60_000 }), { level: 'stale', dim: false, noData: false });
  assert.equal(freshness({ ...ok, ageMs: 5_000, stale: true }).level, 'stale');
  assert.deepEqual(freshness({ ...ok, ageMs: 3 * 60_000 - 1 }).dim, false);
  assert.deepEqual(freshness({ ...ok, ageMs: 3 * 60_000 }), { level: 'stale', dim: true, noData: false });
  assert.equal(freshness({ ...ok, ageMs: 10 * 60_000 - 1 }).noData, false);
  assert.deepEqual(freshness({ ...ok, ageMs: 10 * 60_000 }), { level: 'stale', dim: true, noData: true });
  assert.equal(freshness({ ageMs: 1_000, stale: true, reachable: false }).level, 'offline');
  assert.equal(freshness({ ageMs: 1_000, stale: false, reachable: false }).level, 'offline');
  assert.deepEqual(freshness({ ageMs: Infinity, stale: false, reachable: true }), { level: 'stale', dim: true, noData: true });
});

test('formatAge and formatClock', () => {
  assert.equal(formatAge(12_400), '12 s');
  assert.equal(formatAge(59_999), '59 s');
  assert.equal(formatAge(60_000), '1 min');
  assert.equal(formatAge(150_000), '2 min');
  assert.equal(formatAge(2 * 3600_000), '2 h');
  assert.equal(formatAge(-5), '0 s');
  assert.equal(formatClock(new Date('2026-12-08T05:41:00.000Z')), '9:41 PM');
  assert.equal(formatClock(new Date('2026-07-01T16:05:00.000Z')), '9:05 AM');
  assert.equal(formatClock('nope'), '');
});
