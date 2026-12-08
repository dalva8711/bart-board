import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeEtd } from '../../server/normalize.js';
import { filterPlatforms, buildRows } from '../../public/model.js';
import {
  DEFAULTS, STORAGE_KEY, validate, parseUrlOverrides, loadLocal, saveLocal, resolveStartup, effective,
  fold, matchStation,
} from '../../public/settings.js';
import { DEFAULT_THEME } from '../../public/theme.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const load = (name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));

const S = (extra = {}) => ({ station: 'MONT', platform: null, direction: null, timesPerRow: 3, theme: { ...DEFAULT_THEME }, ...extra });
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

test('DEFAULTS are EMBR, all platforms, 3 times per row, the default theme, and frozen', () => {
  assert.deepEqual({ ...DEFAULTS }, {
    station: 'EMBR', platform: null, direction: null, timesPerRow: 3,
    theme: { mode: 'sun', darkFrom: '19:00', darkTo: '07:00', nightDim: false },
  });
  assert.ok(Object.isFrozen(DEFAULTS));
  assert.ok(Object.isFrozen(DEFAULTS.theme));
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

const T0 = '2026-12-07T19:00:00.000Z';

test('saveLocal then loadLocal round-trips under the v1 key', () => {
  const st = memoryStorage();
  const rec = { settings: S({ platform: 2 }), savedAt: '2026-12-07T20:00:00.000Z', pending: false };
  assert.equal(saveLocal(st, rec), true);
  assert.ok(st.data.has(STORAGE_KEY));
  assert.deepEqual(loadLocal(st), rec);
  assert.equal(saveLocal(st, { settings: S(), savedAt: null, pending: true }), true);
  assert.deepEqual(loadLocal(st), { settings: S(), savedAt: null, pending: true });
});

test('loadLocal reads an old 4-key record with DEFAULT_THEME', () => {
  const st = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S4({ timesPerRow: 2 }), savedAt: T0, pending: false }) });
  assert.deepEqual(loadLocal(st), { settings: S({ timesPerRow: 2 }), savedAt: T0, pending: false });
  const bad = memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S({ theme: TH({ mode: 'x' }) }) }) });
  assert.equal(loadLocal(bad), null);
});

test('loadLocal returns null for missing, corrupt or invalid records; bad savedAt becomes null', () => {
  assert.equal(loadLocal(memoryStorage()), null);
  assert.equal(loadLocal(null), null);
  assert.equal(loadLocal(memoryStorage({ [STORAGE_KEY]: '{not json' })), null);
  assert.equal(loadLocal(memoryStorage({ [STORAGE_KEY]: '"x"' })), null);
  assert.equal(loadLocal(memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S({ station: 'bad' }) }) })), null);
  const rec = loadLocal(memoryStorage({ [STORAGE_KEY]: JSON.stringify({ settings: S(), savedAt: 'yesterday', pending: 'yes' }) }));
  assert.deepEqual(rec, { settings: S(), savedAt: null, pending: false });
});

test('storage that throws never breaks loadLocal/saveLocal', () => {
  assert.equal(loadLocal(throwing), null);
  assert.equal(saveLocal(throwing, { settings: S(), savedAt: null, pending: true }), false);
  assert.equal(saveLocal(null, { settings: S() }), false);
});

// ---------- resolveStartup ----------

const T1 = '2026-12-07T20:00:00.000Z';
const T2 = '2026-12-07T21:00:00.000Z';

test('resolveStartup: local empty -> adopt the server copy (or keep defaults if the server has none)', () => {
  assert.deepEqual(resolveStartup(null, { settings: S(), savedAt: T1 }), { action: 'adopt', settings: S(), savedAt: T1 });
  assert.deepEqual(resolveStartup(null, { settings: null, savedAt: null }), { action: 'keep', retry: false });
  assert.deepEqual(resolveStartup(null, { settings: S({ station: 'x' }), savedAt: T1 }), { action: 'keep', retry: false });
});

test('resolveStartup: local pending -> push local, even if the server copy is newer', () => {
  const local = { settings: S({ station: '12TH' }), savedAt: T1, pending: true };
  assert.deepEqual(resolveStartup(local, { settings: S(), savedAt: T2 }), { action: 'push', settings: local.settings });
  assert.deepEqual(resolveStartup(local, { settings: null, savedAt: null }), { action: 'push', settings: local.settings });
});

test('resolveStartup: server newer -> adopt; server older or same -> keep', () => {
  const local = { settings: S({ station: '12TH' }), savedAt: T1, pending: false };
  assert.deepEqual(resolveStartup(local, { settings: S(), savedAt: T2 }), { action: 'adopt', settings: S(), savedAt: T2 });
  assert.deepEqual(resolveStartup({ ...local, savedAt: T2 }, { settings: S(), savedAt: T1 }), { action: 'keep', retry: false });
  assert.deepEqual(resolveStartup(local, { settings: S(), savedAt: T1 }), { action: 'keep', retry: false });
  // Never synced locally but not pending (e.g. an older record): the server copy wins.
  assert.deepEqual(resolveStartup({ ...local, savedAt: null }, { settings: S(), savedAt: T1 }).action, 'adopt');
  // Server has nothing: keep local.
  assert.deepEqual(resolveStartup(local, { settings: null, savedAt: null }), { action: 'keep', retry: false });
});

test('resolveStartup: server unreachable -> keep local and retry', () => {
  assert.deepEqual(resolveStartup({ settings: S(), savedAt: T1, pending: false }, null), { action: 'keep', retry: true });
  assert.deepEqual(resolveStartup({ settings: S(), savedAt: null, pending: true }, null), { action: 'keep', retry: true });
  assert.deepEqual(resolveStartup(null, null), { action: 'keep', retry: true });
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

test('resolveStartup adopts a 4-key server copy with DEFAULT_THEME', () => {
  assert.deepEqual(resolveStartup(null, { settings: S4(), savedAt: T1 }), { action: 'adopt', settings: S(), savedAt: T1 });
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
