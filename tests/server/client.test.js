import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '../../server/bart-client.js';
import { mockSource } from '../../server/sources.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'SENTINEL-KEY-123';
const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status });
const make = (fetch, extra = {}) => createClient({ apiKey: KEY, fetch, timeoutMs: 50, retryDelayMs: 1, ...extra });

function scripted(...steps) {
  const urls = [];
  const fetch = async (url, init) => {
    urls.push(String(url));
    const step = steps[Math.min(urls.length, steps.length) - 1];
    return typeof step === 'function' ? step(url, init) : step;
  };
  return { fetch, urls };
}

test('builds the etd URL with key and json=y', async () => {
  const s = scripted(jsonRes({ root: {} }));
  await make(s.fetch).fetchEtd('EMBR');
  const u = new URL(s.urls[0]);
  assert.equal(u.origin + u.pathname, 'https://api.bart.gov/api/etd.aspx');
  assert.equal(u.searchParams.get('cmd'), 'etd');
  assert.equal(u.searchParams.get('orig'), 'EMBR');
  assert.equal(u.searchParams.get('key'), KEY);
  assert.equal(u.searchParams.get('json'), 'y');
});

test('stations URL', async () => {
  const s = scripted(jsonRes({ root: {} }));
  await make(s.fetch).fetchStations();
  const u = new URL(s.urls[0]);
  assert.equal(u.pathname, '/api/stn.aspx');
  assert.equal(u.searchParams.get('cmd'), 'stns');
});

test('a hanging fetch aborts at the timeout and is retried once', async () => {
  const hang = (url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  const s = scripted(hang);
  await assert.rejects(make(s.fetch, { timeoutMs: 20 }).fetchEtd('EMBR'), (e) => e.code === 'timeout');
  assert.equal(s.urls.length, 2);
});

test('network error retries once then succeeds', async () => {
  const s = scripted(() => { throw new TypeError('fetch failed'); }, jsonRes({ ok: 1 }));
  assert.deepEqual(await make(s.fetch).fetchEtd('EMBR'), { ok: 1 });
  assert.equal(s.urls.length, 2);
});

test('HTTP 5xx retries once, then fails with http_5xx', async () => {
  const s = scripted(() => jsonRes({}, 503));
  await assert.rejects(make(s.fetch).fetchEtd('EMBR'), (e) => e.code === 'http_5xx');
  assert.equal(s.urls.length, 2);
});

test('HTTP 4xx does not retry', async () => {
  const s = scripted(() => jsonRes({}, 403));
  await assert.rejects(make(s.fetch).fetchEtd('EMBR'), (e) => e.code === 'http_error');
  assert.equal(s.urls.length, 1);
});

test('BART HTTP-200 error body throws bart_error without retry', async () => {
  const body = { root: { message: { error: { text: 'Invalid orig' } } } };
  const s = scripted(() => jsonRes(body));
  await assert.rejects(make(s.fetch).fetchEtd('XXXX'), (e) => e.code === 'bart_error');
  assert.equal(s.urls.length, 1);
});

test('unparseable body does not retry', async () => {
  const s = scripted(() => new Response('<html>', { status: 200 }));
  await assert.rejects(make(s.fetch).fetchEtd('EMBR'), (e) => e.code === 'bad_response');
  assert.equal(s.urls.length, 1);
});

test('missing key fails without calling fetch', async () => {
  const s = scripted(jsonRes({}));
  await assert.rejects(createClient({ fetch: s.fetch }).fetchEtd('EMBR'), (e) => e.code === 'no_api_key');
  assert.equal(s.urls.length, 0);
});

test('the key never appears in error messages', async () => {
  const failures = [
    () => { throw new TypeError(`fetch failed https://x?key=${KEY}`); },
    () => jsonRes({}, 500),
    () => jsonRes({}, 404),
    () => new Response('nope'),
    () => jsonRes({ root: { message: { error: { text: 'Invalid key' } } } }),
  ];
  for (const f of failures) {
    await assert.rejects(make(scripted(f).fetch).fetchEtd('EMBR'), (e) => {
      assert.ok(!JSON.stringify([e.message, e.stack, e.code]).includes(KEY));
      return true;
    });
  }
});

test('mockSource maps EMBR to its fixture, others to the empty fixture, rejects bad abbr', async () => {
  const src = mockSource(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures'));
  assert.ok((await src.etd('EMBR')).root.station[0].etd.length > 0);
  assert.equal((await src.etd('12TH')).root.station[0].etd, undefined);
  assert.equal((await src.stations()).root.stations.station.length, 50);
  await assert.rejects(src.etd('../x'));
});

test('advisories and elevators URLs use bsa.aspx with cmd, key and json=y', async () => {
  for (const [method, cmd] of [['fetchAdvisories', 'bsa'], ['fetchElevators', 'elev']]) {
    const s = scripted(jsonRes({ root: {} }));
    await make(s.fetch)[method]();
    const u = new URL(s.urls[0]);
    assert.equal(u.origin + u.pathname, 'https://api.bart.gov/api/bsa.aspx', method);
    assert.equal(u.searchParams.get('cmd'), cmd);
    assert.equal(u.searchParams.get('key'), KEY);
    assert.equal(u.searchParams.get('json'), 'y');
  }
});

test('advisories and elevators errors never contain the key', async () => {
  const failures = [
    () => { throw new TypeError(`fetch failed https://x?key=${KEY}`); },
    () => jsonRes({}, 500),
    () => jsonRes({ root: { message: { error: { text: 'Invalid key' } } } }),
  ];
  for (const method of ['fetchAdvisories', 'fetchElevators']) {
    for (const f of failures) {
      await assert.rejects(make(scripted(f).fetch)[method](), (e) => {
        assert.ok(!JSON.stringify([e.message, e.stack, e.code]).includes(KEY));
        return true;
      });
    }
  }
});

test('mockSource serves the bsa and elev fixtures', async () => {
  const src = mockSource(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures'));
  assert.equal((await src.bsa()).root.bsa[0]['@id'], '560');
  assert.equal((await src.elev()).root.bsa[0].type, 'ELEVATOR');
});
