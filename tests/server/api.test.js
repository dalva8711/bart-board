import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../server/app.js';
import { BartError } from '../../server/errors.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const fx = (n) => JSON.parse(readFileSync(path.join(dir, n), 'utf8'));
const KEY = 'SENTINEL-KEY-456';

const servers = [];
afterEach(() => { while (servers.length) servers.pop().close(); });

async function start(opts = {}) {
  const state = { etdCalls: [], stationCalls: 0, etdImpl: () => fx('etd-embr.json'), stationsImpl: () => fx('stations.json'), t: Date.parse('2026-12-08T05:07:17Z') };
  const source = {
    async etd(abbr) { state.etdCalls.push(abbr); return state.etdImpl(abbr); },
    async stations() { state.stationCalls++; return state.stationsImpl(); },
  };
  const server = createApp({ source, now: () => state.t, apiKey: KEY, ...opts }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  servers.push(server);
  state.get = async (p) => { const res = await fetch(`http://127.0.0.1:${server.address().port}${p}`); return { res, text: await res.clone().text(), body: await res.json().catch(() => null) }; };
  return state;
}

test('GET /api/departures/embr returns the normalized contract', async () => {
  const s = await start();
  const { res, body } = await s.get('/api/departures/embr');
  assert.equal(res.status, 200);
  assert.deepEqual(body.station, { abbr: 'EMBR', name: 'Embarcadero', lat: 37.792874, lon: -122.39702 });
  assert.equal(body.updatedAt, '2026-12-08T05:07:17.000Z');
  assert.equal(body.serverTime, '2026-12-08T05:07:17.000Z');
  assert.equal(body.stale, false);
  assert.ok(body.platforms.length >= 2);
  assert.equal(typeof body.platforms[0].departures[0].minutes, 'number');
  assert.deepEqual(s.etdCalls, ['EMBR']);
});

test('a second request within 20 s does not call upstream; serverTime advances, updatedAt stays', async () => {
  const s = await start();
  await s.get('/api/departures/EMBR');
  s.t += 10_000;
  const { body } = await s.get('/api/departures/EMBR');
  assert.equal(s.etdCalls.length, 1);
  assert.equal(body.updatedAt, '2026-12-08T05:07:17.000Z');
  assert.equal(body.serverTime, '2026-12-08T05:07:27.000Z');
});

test('no trains: 200, platforms [], stale false', async () => {
  const s = await start();
  s.etdImpl = () => fx('etd-empty.json');
  const { res, body } = await s.get('/api/departures/EMBR');
  assert.equal(res.status, 200);
  assert.deepEqual(body.platforms, []);
  assert.equal(body.stale, false);
});

test('bad input is 404 unknown_station and never reaches the source', async () => {
  const s = await start();
  for (const p of ['xx', 'EMBRX', '..%2Fx', 'ZZZZ', '%20%20%20%20', 'E%00BR']) {
    const { res, body } = await s.get(`/api/departures/${p}`);
    assert.equal(res.status, 404, p);
    assert.deepEqual(body, { error: 'unknown_station' }, p);
  }
  assert.equal(s.etdCalls.length, 0);
});

test('success then failure: 200 stale with original updatedAt; back-off protects BART', async () => {
  const s = await start();
  await s.get('/api/departures/EMBR');
  s.t += 21_000;
  s.etdImpl = () => { throw new BartError('timeout'); };
  let { res, body } = await s.get('/api/departures/EMBR');
  assert.equal(res.status, 200);
  assert.equal(body.stale, true);
  assert.equal(body.updatedAt, '2026-12-08T05:07:17.000Z');
  assert.equal(body.serverTime, '2026-12-08T05:07:38.000Z');
  assert.ok(body.platforms.length > 0);
  s.t += 5_000;
  await s.get('/api/departures/EMBR');
  assert.equal(s.etdCalls.length, 2);
  const h = (await s.get('/api/health')).body;
  assert.equal(h.upstream.lastError, 'timeout');
  assert.ok(h.upstream.lastErrorAt);
  assert.ok(h.upstream.lastSuccessAt);
});

test('failure with no history is 502 upstream_unavailable', async () => {
  const s = await start();
  s.etdImpl = () => { throw new BartError('network'); };
  const { res, body } = await s.get('/api/departures/EMBR');
  assert.equal(res.status, 502);
  assert.deepEqual(body, { error: 'upstream_unavailable' });
});

test('BART error body (invalid response) is a failure, not data', async () => {
  const s = await start();
  s.etdImpl = () => fx('etd-error.json');
  const { res } = await s.get('/api/departures/EMBR');
  assert.equal(res.status, 502);
});

test('/api/stations: sorted list, cached', async () => {
  const s = await start();
  const { res, body } = await s.get('/api/stations');
  assert.equal(res.status, 200);
  assert.equal(body.stations.length, 50);
  assert.equal(body.stations[0].abbr, '12TH');
  assert.equal(body.updatedAt, '2026-12-08T05:07:17.000Z');
  await s.get('/api/stations');
  await s.get('/api/departures/EMBR');
  assert.equal(s.stationCalls, 1);
});

test('stations unreachable at boot: bundled snapshot keeps validation working', async () => {
  const s = await start();
  s.stationsImpl = () => { throw new BartError('network'); };
  const list = await s.get('/api/stations');
  assert.equal(list.res.status, 200);
  assert.equal(list.body.stations.length, 50);
  assert.equal(list.body.updatedAt, null);
  assert.equal((await s.get('/api/departures/EMBR')).res.status, 200);
  assert.equal((await s.get('/api/departures/ZZZZ')).res.status, 404);
});

test('snapshot fallback gives the same full list on every request', async () => {
  const s = await start();
  s.stationsImpl = () => { throw new BartError('network'); };
  const first = (await s.get('/api/stations')).body;
  const second = (await s.get('/api/stations')).body;
  assert.equal(first.stations.length, 50);
  assert.deepEqual(second, first);
  assert.equal(typeof first.stations[0].lat, 'number');
});

test('/api/settings is gone: GET and PUT are JSON 404 not_found', async () => {
  const s = await start();
  const port = new URL((await s.get('/api/health')).res.url).port;
  const get = await s.get('/api/settings');
  assert.equal(get.res.status, 404);
  assert.deepEqual(get.body, { error: 'not_found' });
  const put = await fetch(`http://127.0.0.1:${port}/api/settings`, {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ station: 'EMBR' }),
  });
  assert.equal(put.status, 404);
  assert.deepEqual(await put.json(), { error: 'not_found' });
});

test('unknown /api path is JSON 404', async () => {
  const s = await start();
  const { res, body } = await s.get('/api/foo');
  assert.equal(res.status, 404);
  assert.deepEqual(body, { error: 'not_found' });
  assert.match(res.headers.get('content-type'), /json/);
});

test('health includes upstream block', async () => {
  const s = await start();
  const { body } = await s.get('/api/health');
  assert.deepEqual(body.upstream, { lastSuccessAt: null, lastErrorAt: null, lastError: null });
});

test('mock mode: EMBR full board, other stations empty, no network', async () => {
  const realFetch = globalThis.fetch;
  const server = createApp({ mock: true }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  servers.push(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  const embr = await (await realFetch(`${base}/api/departures/EMBR`)).json();
  assert.ok(embr.platforms.length > 0);
  const other = await (await realFetch(`${base}/api/departures/12TH`)).json();
  assert.deepEqual(other.platforms, []);
  assert.equal(other.station.name, '12th St./Oakland City Center');
});

test('the API key never appears in any response or console output, including errors', async () => {
  const logged = [];
  const orig = { log: console.log, warn: console.warn, error: console.error };
  for (const k of Object.keys(orig)) console[k] = (...a) => logged.push(a.map(String).join(' '));
  const bodies = [];
  try {
    const s = await start();
    s.etdImpl = () => { throw new BartError('network', { detail: 'boom' }); };
    for (const p of ['/api/departures/EMBR', '/api/departures/ZZZZ', '/api/stations', '/api/health', '/api/nope']) bodies.push((await s.get(p)).text);
    s.etdImpl = () => fx('etd-embr.json');
    s.t += 60_000;
    bodies.push((await s.get('/api/departures/EMBR')).text);
  } finally {
    Object.assign(console, orig);
  }
  for (const text of [...bodies, ...logged]) assert.ok(!text.includes(KEY));
});
