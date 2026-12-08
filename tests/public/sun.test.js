import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sunTimes } from '../../public/sun.js';

const EMBR = [37.7929, -122.3971];
const ANTC = [37.995388, -121.780420]; // Antioch
const MLBR = [37.599787, -122.386078]; // Millbrae

const MIN = 60_000;

/** A UTC instant from a Pacific wall-clock time with an explicit offset ("-07:00" PDT, "-08:00" PST). */
const at = (iso) => new Date(iso).getTime();

function near(actual, expectedMs, tolMin, label) {
  assert.ok(actual instanceof Date, `${label}: not a Date`);
  const diff = Math.abs(actual.getTime() - expectedMs) / MIN;
  assert.ok(diff <= tolMin, `${label}: off by ${diff.toFixed(1)} min (${actual.toISOString()})`);
}

test('EMBR on the June solstice: sunrise ≈ 5:48 AM PDT, sunset ≈ 8:35 PM PDT (±3 min)', () => {
  const r = sunTimes({ y: 2026, m: 6, d: 21 }, ...EMBR);
  assert.equal(r.polar, null);
  near(r.sunrise, at('2026-06-21T05:48:00-07:00'), 3, 'sunrise');
  near(r.sunset, at('2026-06-21T20:35:00-07:00'), 3, 'sunset');
});

test('EMBR on the December solstice: sunrise ≈ 7:20 AM PST, sunset ≈ 4:54 PM PST (±3 min)', () => {
  const r = sunTimes({ y: 2026, m: 12, d: 21 }, ...EMBR);
  assert.equal(r.polar, null);
  near(r.sunrise, at('2026-12-21T07:20:00-08:00'), 3, 'sunrise');
  near(r.sunset, at('2026-12-21T16:54:00-08:00'), 3, 'sunset');
});

test('DST change days: sunrise is before sunset, both on that Pacific date', () => {
  const la = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' });
  for (const [y, m, d] of [[2026, 3, 8], [2026, 11, 1]]) {
    const r = sunTimes({ y, m, d }, ...EMBR);
    assert.ok(r.sunrise < r.sunset, `${y}-${m}-${d}`);
    const want = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    assert.equal(la.format(r.sunrise), want);
    assert.equal(la.format(r.sunset), want);
    const lengthH = (r.sunset - r.sunrise) / 3_600_000;
    assert.ok(lengthH > 10 && lengthH < 12.5, `day length ${lengthH}`);
  }
});

test('Antioch and Millbrae are within 5 min of EMBR', () => {
  for (const date of [{ y: 2026, m: 6, d: 21 }, { y: 2026, m: 12, d: 21 }, { y: 2026, m: 3, d: 20 }]) {
    const e = sunTimes(date, ...EMBR);
    for (const place of [ANTC, MLBR]) {
      const r = sunTimes(date, ...place);
      assert.ok(Math.abs(r.sunrise - e.sunrise) < 5 * MIN, `sunrise ${place} ${JSON.stringify(date)}`);
      assert.ok(Math.abs(r.sunset - e.sunset) < 5 * MIN, `sunset ${place} ${JSON.stringify(date)}`);
    }
  }
});

test('polar latitudes: 78° N is polar day in June and polar night in December', () => {
  assert.deepEqual(sunTimes({ y: 2026, m: 6, d: 21 }, 78, 15), { sunrise: null, sunset: null, polar: 'day' });
  assert.deepEqual(sunTimes({ y: 2026, m: 12, d: 21 }, 78, 15), { sunrise: null, sunset: null, polar: 'night' });
  assert.equal(sunTimes({ y: 2026, m: 12, d: 21 }, -78, 15).polar, 'day');
});
