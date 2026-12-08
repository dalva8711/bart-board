import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_THEME, THEME_MODES, FALLBACK_COORDS, validateTheme, laMinutes, laDate, resolveTheme,
  toMinutes, fromMinutes, formatHHMM, stepTime,
} from '../../public/theme.js';
import { sunTimes } from '../../public/sun.js';
import { validateTheme as serverValidateTheme, DEFAULT_THEME as SERVER_DEFAULT_THEME } from '../../server/settings.js';

const TH = (extra = {}) => ({ ...DEFAULT_THEME, ...extra });
const MIN = 60_000;
/** Pacific wall-clock time with an explicit offset: "-08:00" PST, "-07:00" PDT. */
const d = (iso) => new Date(iso);
const resolve = (theme, iso, extra = {}) => resolveTheme({ theme, now: d(iso), coords: FALLBACK_COORDS, ...extra });

// ---------- Schema ----------

test('DEFAULT_THEME is sun, 19:00 → 07:00, no night dim, frozen and valid', () => {
  assert.deepEqual({ ...DEFAULT_THEME }, { mode: 'sun', darkFrom: '19:00', darkTo: '07:00', nightDim: false });
  assert.ok(Object.isFrozen(DEFAULT_THEME));
  assert.deepEqual(validateTheme(DEFAULT_THEME), { ok: true, theme: { ...DEFAULT_THEME } });
  assert.deepEqual([...THEME_MODES], ['sun', 'light', 'dark', 'schedule', 'system']);
});

test('validateTheme rejects bad fields, missing and unknown keys', () => {
  const { mode: _m, ...noMode } = DEFAULT_THEME;
  for (const t of [
    TH({ mode: 'auto' }), TH({ darkFrom: '19:15' }), TH({ darkFrom: '24:00' }), TH({ darkTo: '7:00' }),
    TH({ darkFrom: '07:00' }), TH({ nightDim: 'true' }), noMode, TH({ x: 1 }), null, [], 'sun',
  ]) assert.deepEqual(validateTheme(t), { ok: false }, JSON.stringify(t));
});

test('client and server theme validators agree (the server is the authority)', () => {
  assert.deepEqual({ ...DEFAULT_THEME }, { ...SERVER_DEFAULT_THEME });
  const nullProto = Object.assign(Object.create(null), DEFAULT_THEME);
  class Theme { constructor() { Object.assign(this, DEFAULT_THEME); } }
  const { nightDim: _n, ...missing } = DEFAULT_THEME;
  const cases = [
    ...THEME_MODES.map((mode) => TH({ mode })),
    TH({ darkFrom: '00:00', darkTo: '23:30' }), TH({ darkFrom: '23:30', darkTo: '00:00' }),
    TH({ darkFrom: '12:00', darkTo: '12:30' }), TH({ nightDim: true }),
    TH({ darkFrom: '19:15' }), TH({ darkFrom: '24:00' }), TH({ darkFrom: '7:00' }), TH({ darkTo: '07:00:00' }),
    TH({ darkFrom: ' 19:00' }), TH({ darkFrom: 1900 }), TH({ darkFrom: '07:00' }),
    TH({ mode: 'auto' }), TH({ mode: 'SUN' }), TH({ mode: '' }),
    TH({ nightDim: 'false' }), TH({ nightDim: 0 }), TH({ nightDim: null }),
    missing, TH({ extra: 1 }), { ...missing, extra: false }, {},
    null, undefined, [], [DEFAULT_THEME], 'sun', 42, true,
    nullProto, new Theme(), new Date(),
    JSON.parse('{"__proto__":{"x":1},"mode":"sun","darkFrom":"19:00","darkTo":"07:00","nightDim":false}'),
    JSON.parse('{"__proto__":null,"mode":"sun","darkFrom":"19:00","darkTo":"07:00"}'),
  ];
  for (const t of cases) {
    const client = validateTheme(t);
    const server = serverValidateTheme(t);
    const label = (() => { try { return JSON.stringify(t) ?? String(t); } catch { return String(t); } })();
    assert.equal(client.ok, server !== null, `validity differs for ${label}`);
    if (client.ok) assert.deepEqual(client.theme, server, label);
  }
  // Sanity: the list has both outcomes.
  assert.ok(cases.some((t) => validateTheme(t).ok));
  assert.equal(validateTheme(nullProto).ok, true);
  assert.equal(validateTheme(new Theme()).ok, false);
});

// ---------- Pacific time ----------

test('laMinutes / laDate use Pacific time when the UTC date differs', () => {
  // 2026-12-08 03:30 UTC is 2026-12-07 19:30 PST.
  const t = new Date('2026-12-08T03:30:00Z');
  assert.equal(laMinutes(t), 19 * 60 + 30);
  assert.deepEqual(laDate(t), { y: 2026, m: 12, d: 7 });
  // Midnight is minute 0 (h23), not 24:00.
  assert.equal(laMinutes(d('2026-12-08T00:00:00-08:00')), 0);
  assert.deepEqual(laDate(d('2026-12-08T00:00:00-08:00')), { y: 2026, m: 12, d: 8 });
  assert.equal(laMinutes(d('2026-12-07T23:59:59-08:00')), 1439);
});

test('laMinutes / laDate across both DST changes', () => {
  // Spring forward 2026-03-08: 01:59 PST → 03:00 PDT.
  assert.equal(laMinutes(new Date('2026-03-08T09:59:00Z')), 1 * 60 + 59);
  assert.equal(laMinutes(new Date('2026-03-08T10:00:00Z')), 3 * 60);
  assert.deepEqual(laDate(new Date('2026-03-08T10:00:00Z')), { y: 2026, m: 3, d: 8 });
  // Fall back 2026-11-01: 01:59 PDT → 01:00 PST.
  assert.equal(laMinutes(new Date('2026-11-01T08:59:00Z')), 1 * 60 + 59);
  assert.equal(laMinutes(new Date('2026-11-01T09:00:00Z')), 1 * 60);
  assert.equal(laMinutes(new Date('2026-11-01T15:00:00Z')), 7 * 60);
});

// ---------- Schedule helpers ----------

test('toMinutes / fromMinutes / formatHHMM', () => {
  assert.equal(toMinutes('19:30'), 1170);
  assert.equal(fromMinutes(1170), '19:30');
  assert.equal(fromMinutes(1440), '00:00');
  assert.equal(fromMinutes(-30), '23:30');
  assert.equal(formatHHMM('19:00'), '7:00 PM');
  assert.equal(formatHHMM('07:30'), '7:30 AM');
  assert.equal(formatHHMM('00:30'), '12:30 AM');
  assert.equal(formatHHMM('12:00'), '12:00 PM');
});

test('stepTime: 30-min steps, wraps around midnight, skips the other time', () => {
  assert.equal(stepTime('19:00', 30, '07:00'), '19:30');
  assert.equal(stepTime('19:00', -30, '07:00'), '18:30');
  assert.equal(stepTime('23:30', 30, '07:00'), '00:00');
  assert.equal(stepTime('00:00', -30, '07:00'), '23:30');
  assert.equal(stepTime('06:30', 30, '07:00'), '07:30');
  assert.equal(stepTime('07:30', -30, '07:00'), '06:30');
});

// ---------- resolveTheme: fixed modes ----------

test('light, dark and system modes', () => {
  const now = '2026-12-08T12:00:00-08:00';
  assert.deepEqual(resolve(TH({ mode: 'light' }), now), { theme: 'light', night: false, nextChange: null });
  assert.deepEqual(resolve(TH({ mode: 'dark' }), now), { theme: 'dark', night: false, nextChange: null });
  assert.deepEqual(resolve(TH({ mode: 'system' }), now, { systemDark: true }), { theme: 'dark', night: false, nextChange: null });
  assert.deepEqual(resolve(TH({ mode: 'system' }), now, { systemDark: false }), { theme: 'light', night: false, nextChange: null });
  assert.equal(resolve(TH({ mode: 'system' }), now).theme, 'light');
});

test('an invalid theme setting resolves as DEFAULT_THEME (sun)', () => {
  assert.equal(resolve({ mode: 'bogus' }, '2026-12-08T12:00:00-08:00').theme, 'light');
  assert.equal(resolve(null, '2026-12-08T22:00:00-08:00').theme, 'dark');
});

// ---------- resolveTheme: schedule ----------

test('schedule crossing midnight (19:00 → 07:00): from is dark, to is light', () => {
  const t = TH({ mode: 'schedule' });
  assert.equal(resolve(t, '2026-12-08T18:59:59-08:00').theme, 'light');
  assert.equal(resolve(t, '2026-12-08T19:00:00-08:00').theme, 'dark');
  assert.equal(resolve(t, '2026-12-08T23:59:00-08:00').theme, 'dark');
  assert.equal(resolve(t, '2026-12-09T00:00:00-08:00').theme, 'dark');
  assert.equal(resolve(t, '2026-12-09T06:59:59-08:00').theme, 'dark');
  assert.equal(resolve(t, '2026-12-09T07:00:00-08:00').theme, 'light');
  assert.equal(resolve(t, '2026-12-09T12:00:00-08:00').theme, 'light');
});

test('schedule not crossing midnight (01:00 → 06:30)', () => {
  const t = TH({ mode: 'schedule', darkFrom: '01:00', darkTo: '06:30' });
  assert.equal(resolve(t, '2026-12-08T00:59:00-08:00').theme, 'light');
  assert.equal(resolve(t, '2026-12-08T01:00:00-08:00').theme, 'dark');
  assert.equal(resolve(t, '2026-12-08T06:29:00-08:00').theme, 'dark');
  assert.equal(resolve(t, '2026-12-08T06:30:00-08:00').theme, 'light');
  assert.equal(resolve(t, '2026-12-08T23:00:00-08:00').theme, 'light');
});

test('schedule nextChange is the next boundary, also across DST', () => {
  const t = TH({ mode: 'schedule' });
  assert.deepEqual(resolve(t, '2026-12-08T12:00:00-08:00').nextChange, d('2026-12-08T19:00:00-08:00'));
  assert.deepEqual(resolve(t, '2026-12-08T19:00:00-08:00').nextChange, d('2026-12-09T07:00:00-08:00'));
  assert.deepEqual(resolve(t, '2026-12-08T23:10:30-08:00').nextChange, d('2026-12-09T07:00:00-08:00'));
  // Spring forward: dark at 00:00 PST, light at 07:00 PDT (6 real hours later).
  assert.deepEqual(resolve(t, '2026-03-08T00:00:00-08:00').nextChange, d('2026-03-08T07:00:00-07:00'));
  // Fall back: light at 07:00 PST (8 real hours later).
  assert.deepEqual(resolve(t, '2026-11-01T00:00:00-07:00').nextChange, d('2026-11-01T07:00:00-08:00'));
});

// ---------- resolveTheme: sun ----------

test('sun mode flips at EMBR sunrise and sunset, winter and summer', () => {
  for (const day of [{ y: 2026, m: 12, d: 21 }, { y: 2026, m: 6, d: 21 }]) {
    const { sunrise, sunset } = sunTimes(day, FALLBACK_COORDS.lat, FALLBACK_COORDS.lon);
    const r = (ms) => resolveTheme({ theme: DEFAULT_THEME, now: new Date(ms), coords: null });
    assert.equal(r(sunrise.getTime() - MIN).theme, 'dark');
    assert.deepEqual(r(sunrise.getTime() - MIN).nextChange, sunrise);
    assert.equal(r(sunrise.getTime()).theme, 'light');
    assert.deepEqual(r(sunrise.getTime()).nextChange, sunset);
    assert.equal(r(sunset.getTime() - MIN).theme, 'light');
    assert.equal(r(sunset.getTime()).theme, 'dark');
    // After sunset, the next change is tomorrow's sunrise (≈ 24 h after today's ± a few min).
    const next = r(sunset.getTime()).nextChange;
    assert.ok(Math.abs(next - sunrise - 86_400_000) < 5 * MIN);
  }
});

test('sun mode uses the given coordinates, falling back to EMBR when they are missing or invalid', () => {
  // 78° N in December: polar night → dark all day, no next change.
  assert.deepEqual(resolveTheme({ theme: DEFAULT_THEME, now: d('2026-12-21T12:00:00-08:00'), coords: { lat: 78, lon: 15 } }),
    { theme: 'dark', night: false, nextChange: null });
  assert.equal(resolveTheme({ theme: DEFAULT_THEME, now: d('2026-06-21T23:30:00-07:00'), coords: { lat: 78, lon: 15 } }).theme, 'light');
  for (const coords of [undefined, null, {}, { lat: 'x', lon: 1 }, { lat: 200, lon: 0 }]) {
    assert.equal(resolveTheme({ theme: DEFAULT_THEME, now: d('2026-12-21T12:00:00-08:00'), coords }).theme, 'light');
  }
});

// ---------- Night palette ----------

test('night: only with nightDim on, the dark theme showing, and in [23:00, 05:00) Pacific', () => {
  const dark = TH({ mode: 'dark', nightDim: true });
  assert.equal(resolve(dark, '2026-12-08T22:59:00-08:00').night, false);
  assert.equal(resolve(dark, '2026-12-08T23:00:00-08:00').night, true);
  assert.equal(resolve(dark, '2026-12-08T23:30:00-08:00').night, true);
  assert.equal(resolve(dark, '2026-12-09T04:59:00-08:00').night, true);
  assert.equal(resolve(dark, '2026-12-09T05:00:00-08:00').night, false);
  // Off by default.
  assert.equal(resolve(TH({ mode: 'dark' }), '2026-12-08T23:30:00-08:00').night, false);
  // Never in the light theme.
  assert.equal(resolve(TH({ mode: 'light', nightDim: true }), '2026-12-08T23:30:00-08:00').night, false);
  assert.equal(resolve(TH({ mode: 'system', nightDim: true }), '2026-12-08T23:30:00-08:00', { systemDark: false }).night, false);
  // Sun mode at 23:30 is dark, so night applies.
  assert.equal(resolve(TH({ nightDim: true }), '2026-12-08T23:30:00-08:00').night, true);
});
