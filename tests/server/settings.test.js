import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { mkdtemp, rm, readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/app.js';
import { validateSettings, DEFAULT_THEME } from '../../server/settings.js';
import { createSettingsStore, createMemoryStore } from '../../server/settings-store.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const fx = (n) => JSON.parse(readFileSync(path.join(dir, n), 'utf8'));
const KEY = 'SENTINEL-KEY-789';
const T0 = Date.parse('2026-12-08T05:07:17Z');
const ABBRS = ['EMBR', 'MONT', '12TH', 'DALY'];
const GOOD = { station: 'MONT', platform: 2, direction: null, timesPerRow: 2 };
/** What the server returns for GOOD: a copy without theme gets DEFAULT_THEME. */
const GOOD_OUT = { ...GOOD, theme: { ...DEFAULT_THEME } };

const servers = [];
const tmpDirs = [];
afterEach(async () => {
  while (servers.length) servers.pop().close();
  while (tmpDirs.length) await rm(tmpDirs.pop(), { recursive: true, force: true });
});

async function tmp() {
  const d = await mkdtemp(path.join(os.tmpdir(), 'bart-settings-'));
  tmpDirs.push(d);
  return d;
}

/** Captures console output for the duration of fn. */
async function captureLogs(fn) {
  const lines = [];
  const orig = { warn: console.warn, error: console.error, log: console.log };
  for (const k of Object.keys(orig)) console[k] = (...a) => lines.push(a.map(String).join(' '));
  try { await fn(); } finally { Object.assign(console, orig); }
  return lines.join('\n');
}

async function start(opts = {}) {
  const state = { t: T0 };
  const source = { async etd() { return fx('etd-embr.json'); }, async stations() { return fx('stations.json'); } };
  const server = createApp({ source, now: () => state.t, apiKey: KEY, settingsStore: createMemoryStore({ now: () => state.t }), ...opts }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const wrap = async (res) => { const text = await res.text(); let body = null; try { body = JSON.parse(text); } catch {} return { res, text, body }; };
  state.get = async (p) => wrap(await fetch(base + p));
  state.put = async (p, raw, headers = { 'content-type': 'application/json' }) => wrap(await fetch(base + p, { method: 'PUT', headers, body: typeof raw === 'string' ? raw : JSON.stringify(raw) }));
  return state;
}

// ---- validateSettings ----

test('validateSettings accepts a good object and returns a fresh copy with the 4 keys plus theme', () => {
  const input = { station: 'mont', platform: null, direction: 'South', timesPerRow: 3 };
  const r = validateSettings(input, ABBRS);
  assert.equal(r.ok, true);
  assert.deepEqual(r.settings, { station: 'MONT', platform: null, direction: 'South', timesPerRow: 3, theme: { ...DEFAULT_THEME } });
  assert.notEqual(r.settings, input);
  assert.deepEqual(Object.keys(r.settings), ['station', 'platform', 'direction', 'timesPerRow', 'theme']);
  assert.equal(validateSettings({ ...GOOD, platform: 9 }, new Set(ABBRS)).ok, true);
});

test('validateSettings rejects every bad field, unknown keys, missing keys and non-objects', () => {
  const bad = [
    { ...GOOD, station: 'ZZZZ' }, { ...GOOD, station: 'MON' }, { ...GOOD, station: 'MONTX' }, { ...GOOD, station: 12 },
    { ...GOOD, station: 'MO T' }, { ...GOOD, station: null },
    { ...GOOD, platform: 0 }, { ...GOOD, platform: 10 }, { ...GOOD, platform: 1.5 }, { ...GOOD, platform: '2' }, { ...GOOD, platform: -1 },
    { ...GOOD, direction: 'north' }, { ...GOOD, direction: 'East' }, { ...GOOD, direction: '' }, { ...GOOD, direction: 1 },
    { ...GOOD, timesPerRow: 1 }, { ...GOOD, timesPerRow: 4 }, { ...GOOD, timesPerRow: '3' }, { ...GOOD, timesPerRow: null },
    { ...GOOD, theme: 'dark' }, JSON.parse('{"station":"MONT","platform":null,"direction":null,"timesPerRow":3,"__proto__":{}}'),
    { station: 'MONT', platform: null, direction: null },
    null, undefined, [], 'MONT', 3, new Date(),
  ];
  for (const b of bad) assert.deepEqual(validateSettings(b, ABBRS), { ok: false }, JSON.stringify(b));
});

// ---- theme (Phase 4) ----

const THEME = { mode: 'schedule', darkFrom: '20:30', darkTo: '06:00', nightDim: true };

test('validateSettings: a missing theme becomes DEFAULT_THEME (copies saved before Phase 4)', () => {
  assert.deepEqual(DEFAULT_THEME, { mode: 'sun', darkFrom: '19:00', darkTo: '07:00', nightDim: false });
  const r = validateSettings(GOOD, ABBRS);
  assert.deepEqual(r, { ok: true, settings: GOOD_OUT });
  assert.notEqual(r.settings.theme, DEFAULT_THEME); // a fresh copy, never the frozen default
});

test('validateSettings: a valid theme is kept as a fresh copy; every mode and boundary time is accepted', () => {
  const input = { ...GOOD, theme: { ...THEME } };
  const r = validateSettings(input, ABBRS);
  assert.equal(r.ok, true);
  assert.deepEqual(r.settings.theme, THEME);
  assert.notEqual(r.settings.theme, input.theme);
  for (const mode of ['sun', 'light', 'dark', 'schedule', 'system']) {
    assert.equal(validateSettings({ ...GOOD, theme: { ...THEME, mode } }, ABBRS).ok, true, mode);
  }
  for (const [darkFrom, darkTo] of [['00:00', '23:30'], ['23:30', '00:00'], ['07:00', '19:00']]) {
    assert.equal(validateSettings({ ...GOOD, theme: { ...THEME, darkFrom, darkTo } }, ABBRS).ok, true, `${darkFrom}-${darkTo}`);
  }
});

test('validateSettings rejects every bad theme field', () => {
  const t = (patch) => ({ ...GOOD, theme: { ...THEME, ...patch } });
  const { nightDim, ...missing } = THEME;
  const bad = [
    t({ mode: 'auto' }), t({ mode: 'Dark' }), t({ mode: '' }), t({ mode: null }),
    t({ darkFrom: '19:15' }), t({ darkFrom: '24:00' }), t({ darkFrom: '7:00' }), t({ darkFrom: '19:00:00' }), t({ darkFrom: 1900 }),
    t({ darkTo: '07:45' }), t({ darkTo: '' }), t({ darkTo: null }),
    t({ darkFrom: '19:00', darkTo: '19:00' }),
    t({ nightDim: 'true' }), t({ nightDim: 1 }), t({ nightDim: null }),
    t({ extra: 1 }), { ...GOOD, theme: missing }, { ...GOOD, theme: {} },
    { ...GOOD, theme: null }, { ...GOOD, theme: [] }, { ...GOOD, theme: 'dark' }, { ...GOOD, theme: undefined },
  ];
  for (const b of bad) assert.deepEqual(validateSettings(b, ABBRS), { ok: false }, JSON.stringify(b));
});

test('PUT with a theme round-trips; PUT without one gets DEFAULT_THEME', async () => {
  const s = await start();
  const withTheme = await s.put('/api/settings', { ...GOOD, theme: THEME });
  assert.equal(withTheme.res.status, 200);
  assert.deepEqual(withTheme.body.settings, { ...GOOD, theme: THEME });
  assert.deepEqual((await s.get('/api/settings')).body.settings, { ...GOOD, theme: THEME });
  const without = await s.put('/api/settings', GOOD);
  assert.equal(without.res.status, 200);
  assert.deepEqual(without.body.settings, GOOD_OUT);
  const bad = await s.put('/api/settings', { ...GOOD, theme: { ...THEME, darkFrom: '19:15' } });
  assert.equal(bad.res.status, 400);
  assert.deepEqual(bad.body, { error: 'invalid_settings' });
  assert.deepEqual((await s.get('/api/settings')).body.settings, GOOD_OUT);
});

test('GET migrates a 4-key settings file written before Phase 4', async () => {
  const d = await tmp();
  const file = path.join(d, 'data', 'settings.json');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ settings: GOOD, savedAt: '2026-12-07T20:00:00.000Z' }));
  const s = await start({ settingsStore: createSettingsStore({ file }) });
  const { res, body } = await s.get('/api/settings');
  assert.equal(res.status, 200);
  assert.deepEqual(body, { settings: GOOD_OUT, savedAt: '2026-12-07T20:00:00.000Z' });
});

// ---- file store ----

test('file store: missing file reads as null', async () => {
  const d = await tmp();
  const store = createSettingsStore({ file: path.join(d, 'data', 'settings.json') });
  assert.deepEqual(await store.read(), { settings: null, savedAt: null });
});

test('file store: write creates the folder, round-trips, and leaves no .tmp', async () => {
  const d = await tmp();
  const file = path.join(d, 'nested', 'data', 'settings.json');
  const store = createSettingsStore({ file, now: () => T0 });
  const out = await store.write(GOOD);
  assert.deepEqual(out, { settings: GOOD, savedAt: '2026-12-08T05:07:17.000Z' });
  assert.deepEqual(await store.read(), out);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), out);
  assert.deepEqual(await readdir(path.dirname(file)), ['settings.json']);
});

test('file store: corrupt file reads as null, logs once, never logs the contents', async () => {
  const d = await tmp();
  const file = path.join(d, 'settings.json');
  const SECRET = 'CORRUPT-CONTENTS-MARKER';
  await writeFile(file, `{"settings": ${SECRET}`, 'utf8');
  const store = createSettingsStore({ file });
  let r1, r2;
  const logs = await captureLogs(async () => { r1 = await store.read(); r2 = await store.read(); });
  assert.deepEqual(r1, { settings: null, savedAt: null });
  assert.deepEqual(r2, { settings: null, savedAt: null });
  assert.ok(!logs.includes(SECRET), logs);
  assert.ok(!logs.includes(d), 'path not logged');
  assert.equal(logs.split('\n').filter(Boolean).length, 1);

  // Valid JSON with the wrong shape also counts as corrupt.
  await writeFile(file, JSON.stringify([SECRET]), 'utf8');
  const logs2 = await captureLogs(async () => assert.deepEqual(await createSettingsStore({ file }).read(), { settings: null, savedAt: null }));
  assert.ok(!logs2.includes(SECRET));
});

test('file store: a write after a corrupt file replaces it', async () => {
  const d = await tmp();
  const file = path.join(d, 'settings.json');
  await writeFile(file, 'not json', 'utf8');
  const store = createSettingsStore({ file, now: () => T0 });
  await captureLogs(() => store.read());
  await store.write(GOOD);
  assert.deepEqual((await store.read()).settings, GOOD);
});

test('file store: concurrent writes are serialized, last one wins, file is valid JSON', async () => {
  const d = await tmp();
  const file = path.join(d, 'data', 'settings.json');
  let t = T0;
  const store = createSettingsStore({ file, now: () => (t += 1000) });
  const writes = [];
  for (let i = 0; i < 10; i++) writes.push(store.write({ ...GOOD, platform: (i % 9) + 1 }));
  const results = await Promise.all(writes);
  const last = results.at(-1);
  assert.equal(last.settings.platform, 1); // i = 9 → platform 1
  const disk = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(disk, last);
  assert.deepEqual(await readdir(path.dirname(file)), ['settings.json']);
  // savedAt increases in call order, proving serialization.
  const times = results.map((r) => Date.parse(r.savedAt));
  assert.deepEqual(times, [...times].sort((a, b) => a - b));
});

test('file store: a failed write rejects but does not break later writes', async () => {
  const d = await tmp();
  const blocker = path.join(d, 'blocker');
  await writeFile(blocker, 'x', 'utf8'); // a file where a folder is needed → mkdir fails
  const bad = createSettingsStore({ file: path.join(blocker, 'settings.json') });
  await assert.rejects(bad.write(GOOD));
  await assert.rejects(bad.write(GOOD));

  const okFile = path.join(d, 'ok', 'settings.json');
  const store = createSettingsStore({ file: okFile, now: () => T0 });
  await mkdir(path.join(d, 'ok'));
  await writeFile(`${okFile}.tmp`, 'leftover', 'utf8');
  await store.write(GOOD);
  assert.deepEqual((await store.read()).settings, GOOD);
});

test('memory store: same interface, null until written, returns copies', async () => {
  const store = createMemoryStore({ now: () => T0 });
  assert.deepEqual(await store.read(), { settings: null, savedAt: null });
  const s = { ...GOOD };
  const out = await store.write(s);
  s.station = 'EMBR';
  out.settings.station = 'DALY';
  assert.deepEqual(await store.read(), { settings: GOOD, savedAt: '2026-12-08T05:07:17.000Z' });
});

// ---- endpoints ----

test('GET /api/settings is null before any write', async () => {
  const s = await start();
  const { res, body } = await s.get('/api/settings');
  assert.equal(res.status, 200);
  assert.deepEqual(body, { settings: null, savedAt: null });
});

test('PUT then GET round-trips; savedAt is the server clock; station is upper-cased', async () => {
  const s = await start();
  const put = await s.put('/api/settings', { ...GOOD, station: 'mont' });
  assert.equal(put.res.status, 200);
  assert.deepEqual(put.body, { settings: GOOD_OUT, savedAt: '2026-12-08T05:07:17.000Z' });
  s.t += 60_000;
  const get = await s.get('/api/settings');
  assert.deepEqual(get.body, put.body);
  s.t += 1000;
  const put2 = await s.put('/api/settings', { ...GOOD, station: 'EMBR', direction: 'North', platform: null });
  assert.equal(put2.body.savedAt, '2026-12-08T05:08:18.000Z');
  assert.deepEqual((await s.get('/api/settings')).body, put2.body);
});

test('PUT with each bad field, an unknown key or an unknown station → 400 invalid_settings, nothing saved', async () => {
  const s = await start();
  const bad = [
    { ...GOOD, station: 'ZZZZ' }, { ...GOOD, station: 'MON' }, { ...GOOD, station: '../x' },
    { ...GOOD, platform: 0 }, { ...GOOD, platform: 10 }, { ...GOOD, platform: '2' },
    { ...GOOD, direction: 'West' }, { ...GOOD, timesPerRow: 4 },
    { ...GOOD, extra: true }, { station: 'MONT' }, [], {},
  ];
  for (const b of bad) {
    const { res, body } = await s.put('/api/settings', b);
    assert.equal(res.status, 400, JSON.stringify(b));
    assert.deepEqual(body, { error: 'invalid_settings' }, JSON.stringify(b));
  }
  // Top-level JSON primitives are rejected by the strict JSON parser itself → bad_request.
  await captureLogs(async () => {
    for (const raw of ['null', '"MONT"', '3', 'true']) {
      const { res, body } = await s.put('/api/settings', raw);
      assert.equal(res.status, 400, raw);
      assert.deepEqual(body, { error: 'bad_request' }, raw);
    }
  });
  // Wrong content type: no body is parsed → invalid.
  const ct = await s.put('/api/settings', JSON.stringify(GOOD), { 'content-type': 'text/plain' });
  assert.equal(ct.res.status, 400);
  assert.deepEqual(ct.body, { error: 'invalid_settings' });
  assert.deepEqual((await s.get('/api/settings')).body, { settings: null, savedAt: null });
});

test('PUT with malformed JSON → 400 bad_request (not 500), body never logged', async () => {
  const s = await start();
  const raw = '{"station": "MONT", MALFORMED-MARKER';
  let r;
  const logs = await captureLogs(async () => { r = await s.put('/api/settings', raw); });
  assert.equal(r.res.status, 400);
  assert.deepEqual(r.body, { error: 'bad_request' });
  assert.ok(!logs.includes('MALFORMED-MARKER'), logs);
});

test('PUT with a 3 kb body → 413 too_large', async () => {
  const s = await start();
  const big = JSON.stringify({ ...GOOD, pad: 'x'.repeat(3 * 1024) });
  let r;
  await captureLogs(async () => { r = await s.put('/api/settings', big); });
  assert.equal(r.res.status, 413);
  assert.deepEqual(r.body, { error: 'too_large' });
});

test('PUT with an unsupported JSON charset → 415 unsupported, body never logged', async () => {
  const s = await start();
  let r;
  const logs = await captureLogs(async () => {
    r = await s.put('/api/settings', JSON.stringify({ ...GOOD, marker: 'CHARSET-MARKER' }), { 'content-type': 'application/json; charset=latin1' });
  });
  assert.equal(r.res.status, 415);
  assert.deepEqual(r.body, { error: 'unsupported' });
  assert.ok(!logs.includes('CHARSET-MARKER'), logs);
  assert.ok(!logs.includes('latin1'), logs);
  assert.deepEqual((await s.get('/api/settings')).body, { settings: null, savedAt: null });
});

test('a failing store write → 500 internal, logs only the error name', async () => {
  const failing = { async read() { return { settings: null, savedAt: null }; }, async write() { const e = new Error('EACCES /secret/path'); e.name = 'DiskError'; throw e; } };
  const s = await start({ settingsStore: failing });
  let r;
  const logs = await captureLogs(async () => { r = await s.put('/api/settings', GOOD); });
  assert.equal(r.res.status, 500);
  assert.deepEqual(r.body, { error: 'internal' });
  assert.ok(logs.includes('DiskError'));
  assert.ok(!logs.includes('/secret/path'));
});

test('GET treats a stored copy that no longer validates as absent', async () => {
  const store = { async read() { return { settings: { ...GOOD, station: 'ZZZZ' }, savedAt: '2026-12-01T00:00:00.000Z' }; }, async write() { throw new Error('unused'); } };
  const s = await start({ settingsStore: store });
  assert.deepEqual((await s.get('/api/settings')).body, { settings: null, savedAt: null });
});

test('validation falls back to the station snapshot when BART is down', async () => {
  const s = await start({ source: { async etd() { throw new Error('down'); }, async stations() { throw new Error('down'); } } });
  const r = await s.put('/api/settings', GOOD);
  assert.equal(r.res.status, 200);
  assert.equal(r.body.settings.station, 'MONT');
});

test('live mode with no settingsStore uses the file store at settingsFile', async () => {
  const d = await tmp();
  const file = path.join(d, 'data', 'settings.json');
  const s = await start({ settingsStore: undefined, settingsFile: file });
  await s.put('/api/settings', GOOD);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).settings, GOOD_OUT);
  assert.deepEqual(await readdir(path.join(d, 'data')), ['settings.json']);
});

test('mock mode keeps settings in memory and never creates a data folder', async () => {
  const d = await tmp();
  const dataDir = path.join(d, 'data');
  const s = await start({ mock: true, source: undefined, settingsStore: undefined, settingsFile: path.join(dataDir, 'settings.json') });
  const put = await s.put('/api/settings', GOOD);
  assert.equal(put.res.status, 200);
  assert.deepEqual((await s.get('/api/settings')).body.settings, GOOD_OUT);
  assert.equal(existsSync(dataDir), false);
});

test('the API key never appears in any settings response', async () => {
  const s = await start();
  const texts = [
    (await s.get('/api/settings')).text,
    (await s.put('/api/settings', GOOD)).text,
    (await s.get('/api/settings')).text,
    (await s.put('/api/settings', { ...GOOD, platform: 99 })).text,
  ];
  await captureLogs(async () => {
    texts.push((await s.put('/api/settings', '{bad')).text);
    texts.push((await s.put('/api/settings', JSON.stringify({ pad: 'x'.repeat(4096) }))).text);
  });
  for (const t of texts) assert.ok(!t.includes(KEY), t);
});
