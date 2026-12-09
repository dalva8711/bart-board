import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeEtd } from '../../server/normalize.js';
import { filterPlatforms, buildRows } from '../../public/model.js';
import {
  DEFAULTS, STORAGE_KEY, validate, parseUrlOverrides, loadLocal, saveLocal, effective,
  fold, matchStation,
} from '../../public/settings.js';
import { DEFAULT_THEME } from '../../public/theme.js';
import { DEFAULT_EXTRAS } from '../../public/extras.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const load = (name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));

const S = (extra = {}) => ({
  station: 'MONT', platform: null, direction: null, timesPerRow: 3, theme: { ...DEFAULT_THEME }, extras: { ...DEFAULT_EXTRAS }, ...extra,
});
/** A settings copy saved before Phase 6 (theme, no extras). */
const S5 = (extra = {}) => ({ station: 'MONT', platform: null, direction: null, timesPerRow: 3, theme: { ...DEFAULT_THEME }, ...extra });
const EX = (extra = {}) => ({ ...DEFAULT_EXTRAS, ...extra });
/** A settings copy saved before Phase 4 (no theme). */
const S4 = (extra = {}) => ({ station: 'MONT', platform: null, direction: null, timesPerRow: 3, ...extra });
const TH = (extra = {}) => ({ ...DEFAULT_THEME, ...extra });

/** In-memory Storage stand-in. */
function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

const throwing = {
  getItem() { throw new Error('SecurityError'); },
  setItem() { throw new Error('QuotaExceededError'); },
};

// ---------- DEFAULTS / validate ----------

test('DEFAULTS are EMBR, all platforms, 3 times per row, the default theme and extras, and frozen', () => {
  assert.deepEqual({ ...DEFAULTS }, {
    station: 'EMBR', platform: null, direction: null, timesPerRow: 3,
    theme: { mode: 'sun', darkFrom: '19:00', darkTo: '07:00', nightDim: false },
    extras: { advisories: true, elevators: false, bikes: false, walkMin: 0 },
  });
  assert.ok(Object.isFrozen(DEFAULTS));
  assert.ok(Object.isFrozen(DEFAULTS.theme));
  assert.ok(Object.isFrozen(DEFAULTS.extras));
  assert.equal(validate(DEFAULTS).ok, true);
});

test('validate accepts good settings and returns a clean copy', () => {
  for (const s of [S(), S({ platform: 2 }), S({ direction: 'North' }), S({ direction: 'South', platform: 9, timesPerRow: 2 })]) {
    const v = validate(s);
    assert.equal(v.ok, true, JSON.stringify(s));
    assert.deepEqual(v.settings, s);
    assert.notEqual(v.settings, s);
  }
});

test('validate: a 4-key copy (saved before Phase 4) gets DEFAULT_THEME', () => {
  const v = validate(S4({ platform: 2 }));
  assert.equal(v.ok, true);
  assert.deepEqual(v.settings, S({ platform: 2 }));
  assert.notEqual(v.settings.theme, DEFAULT_THEME);
});

test('validate: a copy without extras (saved before Phase 6) gets DEFAULT_EXTRAS', () => {
  const v = validate(S5({ timesPerRow: 2 }));
  assert.equal(v.ok, true);
  assert.deepEqual(v.settings, S({ timesPerRow: 2 }));
  assert.notEqual(v.settings.extras, DEFAULT_EXTRAS);
});

test('validate accepts good extras and returns a clean copy', () => {
  for (const extras of [EX(), EX({ advisories: false }), EX({ elevators: true, bikes: true }), EX({ walkMin: 1 }), EX({ walkMin: 30 })]) {
    const s = S({ extras });
    const v = validate(s);
    assert.deepEqual(v, { ok: true, settings: s }, JSON.stringify(extras));
    assert.notEqual(v.settings.extras, extras);
  }
});

test('validate rejects each bad extras field', () => {
  const { bikes: _b, ...noBikes } = DEFAULT_EXTRAS;
  const bad = [
    EX({ advisories: 'true' }), EX({ advisories: 1 }), EX({ elevators: null }), EX({ bikes: 'no' }),
    EX({ walkMin: -1 }), EX({ walkMin: 31 }), EX({ walkMin: 2.5 }), EX({ walkMin: '5' }), EX({ walkMin: null }),
    noBikes, EX({ extra: 1 }),
    null, [], 'on', undefined, true,
  ];
  for (const extras of bad) assert.deepEqual(validate(S({ extras })), { ok: false }, JSON.stringify(extras));
});

test('validate accepts every theme mode and keeps the schedule times when the mode is not schedule', () => {
  for (const mode of ['sun', 'light', 'dark', 'schedule', 'system']) {
    const s = S({ theme: TH({ mode, darkFrom: '22:30', darkTo: '06:00', nightDim: true }) });
    assert.deepEqual(validate(s), { ok: true, settings: s });
  }
  assert.equal(validate(S({ theme: TH({ darkFrom: '00:00', darkTo: '23:30' }) })).ok, true);
});

test('validate rejects each bad theme field', () => {
  const { nightDim: _n, ...noNight } = DEFAULT_THEME;
  const bad = [
    TH({ mode: 'auto' }), TH({ mode: 'Light' }), TH({ mode: null }),
    TH({ darkFrom: '19:15' }), TH({ darkFrom: '24:00' }), TH({ darkFrom: '7:00' }), TH({ darkFrom: 1900 }),
    TH({ darkTo: '07:01' }), TH({ darkTo: '' }),
    TH({ darkFrom: '07:00', darkTo: '07:00' }),
    TH({ nightDim: 'false' }), TH({ nightDim: 0 }), TH({ nightDim: null }),
    noNight, TH({ extra: 1 }),
    null, 'dark', [], undefined,
  ];
  for (const theme of bad) assert.deepEqual(validate(S({ theme })), { ok: false }, JSON.stringify(theme));
});

test('validate rejects each bad field, unknown and missing keys, and non-objects', () => {
  const bad = [
    S({ station: 'mont' }), S({ station: 'MON' }), S({ station: 'MONTX' }), S({ station: 'MO<T' }), S({ station: 4 }),
    S({ platform: 0 }), S({ platform: 10 }), S({ platform: 1.5 }), S({ platform: '2' }),
    S({ direction: 'north' }), S({ direction: 'East' }), S({ direction: '' }),
    S({ timesPerRow: 1 }), S({ timesPerRow: 4 }), S({ timesPerRow: '3' }), S({ timesPerRow: null }),
    S({ theme: 'dark' }),
    { station: 'MONT', platform: null, direction: null },
    null, undefined, 'MONT', [], 42,
  ];
  for (const b of bad) assert.deepEqual(validate(b), { ok: false }, JSON.stringify(b));
});

// ---------- parseUrlOverrides ----------

test('parseUrlOverrides reads valid values, any case', () => {
  assert.deepEqual(parseUrlOverrides('?station=mont&platform=2&dir=north&times=2'),
    { station: 'MONT', platform: 2, direction: 'North', timesPerRow: 2 });
  assert.deepEqual(parseUrlOverrides('?dir=SOUTH&times=3'), { direction: 'South', timesPerRow: 3 });
  assert.deepEqual(parseUrlOverrides('?dir=NoRtH'), { direction: 'North' });
  assert.deepEqual(parseUrlOverrides('station=%2012th%20'), { station: '12TH' });
  assert.deepEqual(parseUrlOverrides(''), {});
  assert.deepEqual(parseUrlOverrides(undefined), {});
});

test('parseUrlOverrides reads ?theme= as themeMode, any case; unknown modes are dropped', () => {
  for (const mode of ['sun', 'light', 'dark', 'schedule', 'system']) {
    assert.deepEqual(parseUrlOverrides(`?theme=${mode}`), { themeMode: mode });
  }
  assert.deepEqual(parseUrlOverrides('?theme=LIGHT&times=2'), { themeMode: 'light', timesPerRow: 2 });
  assert.deepEqual(parseUrlOverrides('?theme=auto'), {});
  assert.deepEqual(parseUrlOverrides('?theme='), {});
  assert.deepEqual(parseUrlOverrides('?theme=night'), {});
});

test('parseUrlOverrides drops invalid platform/dir/times but passes any non-empty station through', () => {
  assert.deepEqual(parseUrlOverrides('?platform=0&dir=east&times=4'), {});
  assert.deepEqual(parseUrlOverrides('?platform=12&times=two&dir='), {});
  assert.deepEqual(parseUrlOverrides('?platform=2.0'), {});
  assert.deepEqual(parseUrlOverrides('?station=zzzz'), { station: 'ZZZZ' });
  assert.deepEqual(parseUrlOverrides('?station=abc%3Cx'), { station: 'ABC<X' });
  assert.deepEqual(parseUrlOverrides('?station='), {});
  assert.deepEqual(parseUrlOverrides('?station=%20%20'), {});
});

// ---------- loadLocal / saveLocal ----------

test('saveLocal writes { settings } under the v1 key and loadLocal reads it back', () => {
  const st = memoryStorage();
  assert.equal(saveLocal(st, { settings: S({ platform: 2 }) }), true);
  assert.deepEqual(JSON.parse(st.data.get(STORAGE_KEY)), { settings: S({ platform: 2 }) });
  assert.deepEqual(loadLocal(st), { settings: S({ platform: 2 }) });
  // Only settings are written, whatever else the record carries.
  assert.equal(saveLocal(st, { settings: S(), savedAt: '2026-12-07T20:00:00.000Z', pending: true }), true);
  assert.deepEqual(JSON.parse(st.data.get(STORAGE_KEY)), { settings: S() });
});

test('loadLocal reads an old { settings, savedAt, pending } record and drops the extra fields', () => {
  const old = { settings: S({ station: '12TH', timesPerRow: 2 }), savedAt: '2026-12-07T19:00:00.000Z', pending: true };
  assert.deepEqual(loadLocal(memoryStorage({ [STORAGE_KEY]: JSON.stringify(old) })), { settings: old.settings });
  const odd = { settings: S(), savedAt: 'yesterday', pending: 'yes' };
  assert.deepEqual(loadLocal(memoryStorage({ [STORAGE_KEY]: JSON.stringify(odd) })), { settings: S() });
});

test('loadLocal reads an old 4-key record with DEFAULT_THEME', () => {
  const st = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S4({ timesPerRow: 2 }), savedAt: '2026-12-07T19:00:00.000Z', pending: false }) });
  assert.deepEqual(loadLocal(st), { settings: S({ timesPerRow: 2 }) });
  const bad = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S({ theme: TH({ mode: 'x' }) }) }) });
  assert.equal(loadLocal(bad), null);
});

test('loadLocal reads a Phase 4/5 record (no extras) with DEFAULT_EXTRAS; bad extras → null', () => {
  const st = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S5({ platform: 1 }) }) });
  assert.deepEqual(loadLocal(st), { settings: S({ platform: 1 }) });
  const saved = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S({ extras: EX({ walkMin: 7, bikes: true }) }) }) });
  assert.deepEqual(loadLocal(saved).settings.extras, EX({ walkMin: 7, bikes: true }));
  const bad = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S({ extras: EX({ walkMin: 99 }) }) }) });
  assert.equal(loadLocal(bad), null);
});

test('loadLocal returns null for missing, corrupt or invalid records', () => {
  assert.equal(loadLocal(memoryStorage()), null);
  assert.equal(loadLocal(null), null);
  assert.equal(loadLocal(memoryStorage({ [STORAGE_KEY]: '{not json' })), null);
  assert.equal(loadLocal(memoryStorage({ [STORAGE_KEY]: '"x"' })), null);
  assert.equal(loadLocal(memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S({ station: 'bad' }) }) })), null);
  assert.equal(loadLocal(memoryStorage({ [STORAGE_KEY]: JSON.stringify(S()) })), null); // bare settings, no wrapper
});

test('storage that throws never breaks loadLocal/saveLocal', () => {
  assert.equal(loadLocal(throwing), null);
  assert.equal(saveLocal(throwing, { settings: S() }), false);
  assert.equal(saveLocal(null, { settings: S() }), false);
});

// ---------- effective ----------

test('effective: defaults < saved < URL overrides', () => {
  assert.deepEqual(effective(null, {}), { ...DEFAULTS });
  assert.deepEqual(effective(S({ platform: 2, timesPerRow: 2 }), {}), S({ platform: 2, timesPerRow: 2 }));
  assert.deepEqual(effective(S(), { timesPerRow: 2 }), S({ timesPerRow: 2 }));
  assert.deepEqual(effective(null, { station: 'MONT', timesPerRow: 2 }), S({ timesPerRow: 2 }));
  assert.deepEqual(effective(S({ platform: 2 }), { direction: 'North' }), S({ direction: 'North' }));
  assert.deepEqual(effective(S({ direction: 'South' }), { platform: 1 }), S({ platform: 1 }));
  assert.deepEqual(effective(null, { station: 'ZZZZ' }).station, 'ZZZZ');
});

test('effective: a URL themeMode overrides theme.mode only', () => {
  const saved = S({ theme: TH({ mode: 'schedule', darkFrom: '21:00', nightDim: true }) });
  assert.deepEqual(effective(saved, { themeMode: 'light' }).theme, TH({ mode: 'light', darkFrom: '21:00', nightDim: true }));
  assert.deepEqual(effective(null, { themeMode: 'dark' }).theme, TH({ mode: 'dark' }));
  assert.deepEqual(effective(saved, {}).theme, saved.theme);
  // The saved copy is never mutated.
  assert.equal(saved.theme.mode, 'schedule');
  assert.equal(DEFAULTS.theme.mode, 'sun');
});

test('effective passes extras through (a copy), with defaults when missing', () => {
  const saved = S({ extras: EX({ elevators: true, walkMin: 4 }) });
  assert.deepEqual(effective(saved, {}).extras, EX({ elevators: true, walkMin: 4 }));
  assert.deepEqual(effective(saved, { station: 'EMBR', themeMode: 'dark', timesPerRow: 2 }).extras, EX({ elevators: true, walkMin: 4 }));
  assert.notEqual(effective(saved, {}).extras, saved.extras);
  assert.deepEqual(effective(null, {}).extras, DEFAULT_EXTRAS);
  assert.notEqual(effective(null, {}).extras, DEFAULT_EXTRAS);
  assert.deepEqual(effective(S5(), {}).extras, DEFAULT_EXTRAS);
});

test('effective: a URL station other than the saved one drops the saved filter', () => {
  assert.deepEqual(effective(S({ station: 'EMBR', platform: 2 }), { station: 'MONT' }), S());
  assert.deepEqual(effective(S({ platform: 2 }), { station: 'MONT' }), S({ platform: 2 }));
  assert.deepEqual(effective(S({ station: 'EMBR', platform: 2 }), { station: 'MONT', dir: 'x', platform: 1 }), S({ platform: 1 }));
});

// ---------- Station search ----------

test('matchStation searches name, abbr and city, ignoring case and accents', () => {
  const st = { abbr: '12TH', name: '12th St./Oakland City Center', city: 'Oakland' };
  const bf = { abbr: 'BAYF', name: 'Bay Fair', city: 'San Leandro' };
  assert.equal(matchStation(st, '12th'), true);
  assert.equal(matchStation(st, '12TH'), true);
  assert.equal(matchStation(st, 'oakland'), true);
  assert.equal(matchStation(bf, 'bayf'), true);
  assert.equal(matchStation(bf, 'BÄY fáir'), true);
  assert.equal(matchStation(bf, 'leandro'), true);
  assert.equal(matchStation(bf, 'oakland'), false);
  assert.equal(matchStation(bf, '   '), true);
  assert.equal(fold('Ñuñoa Café'), 'nunoa cafe');
});

// ---------- filterPlatforms ----------

test('filterPlatforms on the EMBR fixture: by platform, by direction, both, none', () => {
  const { platforms } = normalizeEtd(load('etd-embr.json'), { abbr: 'EMBR', name: 'Embarcadero' });
  const nums = (ps) => ps.map((p) => p.platform);
  assert.deepEqual(nums(filterPlatforms(platforms, { platform: null, direction: null })), nums(platforms));
  assert.deepEqual(nums(filterPlatforms(platforms, {})), nums(platforms));
  assert.deepEqual(nums(filterPlatforms(platforms, { platform: 2, direction: null })), [2]);
  assert.deepEqual(nums(filterPlatforms(platforms, { platform: null, direction: 'North' })), [2]);
  assert.deepEqual(nums(filterPlatforms(platforms, { platform: null, direction: 'South' })), [1]);
  assert.deepEqual(nums(filterPlatforms(platforms, { platform: 2, direction: 'South' })), []);
  assert.deepEqual(nums(filterPlatforms(platforms, { platform: 4, direction: null })), []);
  // Filtered output feeds buildRows unchanged.
  const rows = buildRows(filterPlatforms(platforms, { platform: 2 }), 2);
  assert.deepEqual(rows.map((p) => p.platform), [2]);
  for (const r of rows[0].rows) assert.ok(r.times.length <= 2);
  assert.deepEqual(filterPlatforms(undefined, { platform: 1 }), []);
});
