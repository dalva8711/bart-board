import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  backoffDelay, isNightlyReloadDue, pixelShift, PIXEL_STEP_MS, HEALTH_MS, HEALTH_TIMEOUT_MS,
} from '../../public/kiosk.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const mid = () => 0.5;

// ---------- Constants ----------

test('constants match the phase plan', () => {
  assert.equal(PIXEL_STEP_MS, 180_000);
  assert.equal(HEALTH_MS, 300_000);
  assert.equal(HEALTH_TIMEOUT_MS, 5_000);
});

// ---------- Backoff ----------

test('backoff sequence without jitter: 2, 4, 8, 15, 30 s then 60 s', () => {
  const seq = [0, 1, 2, 3, 4, 5, 6, 7, 50].map((a) => backoffDelay(a, mid));
  assert.deepEqual(seq, [2000, 4000, 8000, 15000, 30000, 60000, 60000, 60000, 60000]);
});

test('backoff caps at 60 s for huge attempt counts', () => {
  assert.equal(backoffDelay(1e9, mid), 60000);
  assert.equal(backoffDelay(Number.MAX_SAFE_INTEGER, mid), 60000);
});

test('backoff jitter stays within ±10 %', () => {
  const bases = [2000, 4000, 8000, 15000, 30000, 60000];
  bases.forEach((base, attempt) => {
    assert.equal(backoffDelay(attempt, () => 0), base * 0.9);
    assert.equal(backoffDelay(attempt, () => 0.999999), base * 1.1);
    for (let i = 0; i < 200; i++) {
      const d = backoffDelay(attempt);
      assert.ok(d >= base * 0.9 && d <= base * 1.1, `attempt ${attempt}: ${d}`);
    }
  });
});

test('backoff tolerates bad input', () => {
  assert.equal(backoffDelay(-3, mid), 2000);
  assert.equal(backoffDelay(NaN, mid), 2000);
  assert.equal(backoffDelay(undefined, mid), 2000);
  assert.equal(backoffDelay(0, () => NaN), 2000);
  const d = backoffDelay(0, () => 5);
  assert.ok(d >= 1800 && d <= 2200);
});

// ---------- Nightly reload ----------

const due = (loadedAt, now) => isNightlyReloadDue({ loadedAt: new Date(loadedAt), now: new Date(now) });

test('nightly: due just after 03:30 Pacific, not just before (PST)', () => {
  const loaded = '2026-12-07T20:00:00-08:00';
  assert.equal(due(loaded, '2026-12-08T03:29:00-08:00'), false);
  assert.equal(due(loaded, '2026-12-08T03:29:59-08:00'), false);
  assert.equal(due(loaded, '2026-12-08T03:30:00-08:00'), true);
  assert.equal(due(loaded, '2026-12-08T03:31:00-08:00'), true);
});

test('nightly: PDT boundary', () => {
  const loaded = '2026-07-14T12:00:00-07:00';
  assert.equal(due(loaded, '2026-07-15T03:29:00-07:00'), false);
  assert.equal(due(loaded, '2026-07-15T03:30:00-07:00'), true);
});

test('nightly: needs at least 1 h of uptime', () => {
  assert.equal(due('2026-12-08T03:00:00-08:00', '2026-12-08T03:30:00-08:00'), false);
  assert.equal(due('2026-12-08T02:31:00-08:00', '2026-12-08T03:30:00-08:00'), false);
  assert.equal(due('2026-12-08T02:30:00-08:00', '2026-12-08T03:30:00-08:00'), true);
  // Loaded after a boundary: the next one is a day later.
  assert.equal(due('2026-12-08T03:30:00-08:00', '2026-12-08T04:30:00-08:00'), false);
  assert.equal(due('2026-12-08T03:31:00-08:00', '2026-12-09T03:29:00-08:00'), false);
  assert.equal(due('2026-12-08T03:31:00-08:00', '2026-12-09T03:30:00-08:00'), true);
});

test('nightly: a missed window is made up later (iPad asleep)', () => {
  assert.equal(due('2026-12-07T20:00:00-08:00', '2026-12-08T09:15:00-08:00'), true);
  assert.equal(due('2026-12-01T10:00:00-08:00', '2026-12-08T09:15:00-08:00'), true);
});

test('nightly: never due after a reload in the morning (no loop)', () => {
  assert.equal(due('2026-12-08T03:30:05-08:00', '2026-12-08T23:59:00-08:00'), false);
});

test('nightly: spring forward (2026-03-08, 02:00 → 03:00)', () => {
  const loaded = '2026-03-07T22:00:00-08:00';
  assert.equal(due(loaded, '2026-03-08T01:59:00-08:00'), false);
  assert.equal(due(loaded, '2026-03-08T03:29:00-07:00'), false);
  assert.equal(due(loaded, '2026-03-08T03:30:00-07:00'), true);
  // 01:59 PST → 03:30 PDT is only 31 real minutes: too soon.
  assert.equal(due('2026-03-08T01:59:00-08:00', '2026-03-08T03:30:00-07:00'), false);
  // 01:29 PST → 03:30 PDT is 61 real minutes: due.
  assert.equal(due('2026-03-08T01:29:00-08:00', '2026-03-08T03:30:00-07:00'), true);
});

test('nightly: fall back (2026-11-01, 02:00 → 01:00)', () => {
  const loaded = '2026-10-31T22:00:00-07:00';
  assert.equal(due(loaded, '2026-11-01T01:30:00-07:00'), false);
  assert.equal(due(loaded, '2026-11-01T01:30:00-08:00'), false); // the repeated hour
  assert.equal(due(loaded, '2026-11-01T03:29:00-08:00'), false);
  assert.equal(due(loaded, '2026-11-01T03:30:00-08:00'), true);
  // Loaded in the first 01:30; 03:30 PST is 3 real hours later.
  assert.equal(due('2026-11-01T01:30:00-07:00', '2026-11-01T03:30:00-08:00'), true);
});

test('nightly: accepts numbers and rejects invalid dates', () => {
  const a = Date.parse('2026-12-07T20:00:00-08:00');
  const b = Date.parse('2026-12-08T04:00:00-08:00');
  assert.equal(isNightlyReloadDue({ loadedAt: a, now: b }), true);
  assert.equal(isNightlyReloadDue({ loadedAt: NaN, now: b }), false);
  assert.equal(isNightlyReloadDue({ loadedAt: a, now: new Date('x') }), false);
  assert.equal(isNightlyReloadDue({ loadedAt: b, now: a }), false); // clock went backwards
  assert.equal(b - a, 8 * HOUR);
});

// ---------- Pixel shift ----------

test('pixel shift: 9-step cycle within ±2 px, all distinct, starts at the center', () => {
  const steps = Array.from({ length: 9 }, (_, i) => pixelShift(i));
  assert.deepEqual(steps[0], { x: 0, y: 0 });
  for (const { x, y } of steps) {
    assert.ok(Number.isInteger(x) && Math.abs(x) <= 2, `x=${x}`);
    assert.ok(Number.isInteger(y) && Math.abs(y) <= 2, `y=${y}`);
  }
  assert.equal(new Set(steps.map(({ x, y }) => `${x},${y}`)).size, 9);
});

test('pixel shift: repeats every 9 steps, handles large/negative/bad steps', () => {
  for (let i = 0; i < 30; i++) assert.deepEqual(pixelShift(i + 9), pixelShift(i));
  assert.deepEqual(pixelShift(-1), pixelShift(8));
  assert.deepEqual(pixelShift(9 * 1e6 + 4), pixelShift(4));
  assert.deepEqual(pixelShift(NaN), { x: 0, y: 0 });
});
