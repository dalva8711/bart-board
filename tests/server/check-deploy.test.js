import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../../server/app.js';
import { runChecks, normalizeBaseUrl } from '../../scripts/check-deploy.js';
import etdEmbr from '../fixtures/etd-embr.json' with { type: 'json' };
import etdEmpty from '../fixtures/etd-empty.json' with { type: 'json' };
import stationsFx from '../fixtures/stations.json' with { type: 'json' };
import bsaFx from '../fixtures/bsa.json' with { type: 'json' };
import elevFx from '../fixtures/elev.json' with { type: 'json' };

const KEY = 'TEST-KEY-123';
const servers = [];
afterEach(() => { while (servers.length) servers.pop().close(); });

/** Listens on a random port; takes an http.Server or an Express app (app.listen returns the server). */
async function listen(target) {
  const server = target.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

/** The real app (real public/ via express.static) with a live-like fake source; mock stays false. */
async function startApp({ etd = () => etdEmbr } = {}) {
  const source = {
    async etd() { return structuredClone(etd()); },
    async stations() { return structuredClone(stationsFx); },
    async bsa() { return structuredClone(bsaFx); },
    async elev() { return structuredClone(elevFx); },
  };
  return listen(createApp({ source, apiKey: KEY, deploymentId: '' }));
}

/** A stub that answers every check correctly unless `override(path)` returns [status, headers, body]. */
async function startStub(override = () => null) {
  const ok = {
    '/': [200, { 'content-type': 'text/html; charset=utf-8' }, '<!doctype html><title>BART Board</title>'],
    '/styles.css': [200, { 'content-type': 'text/css', 'cache-control': 'no-cache' }, 'body{}'],
    '/api/health': [200, {}, { ok: true, build: 'abcdef012345', mock: false }],
    '/api/stations': [200, {}, { stations: [{ abbr: 'EMBR' }], updatedAt: '2026-12-09T00:00:00.000Z' }],
    '/api/departures/EMBR': [200, {}, { stale: false, platforms: [{ platform: 1 }] }],
    '/api/advisories': [200, {}, { advisories: [] }],
    '/api/elevators': [200, {}, { outages: [] }],
  };
  const server = http.createServer((req, res) => {
    const [status, headers, body] = override(req.url) ?? ok[req.url] ?? [404, {}, { error: 'not_found' }];
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'content-type': 'application/json', ...headers });
    res.end(text);
  });
  return listen(server);
}

const byName = (out, name) => out.results.find((r) => r.name === name);

test('passes against the real app with a live-like source; build is 12 hex', async () => {
  const base = await startApp();
  const out = await runChecks(`${base}/`, { key: KEY });
  assert.equal(out.ok, true, JSON.stringify(out.results));
  assert.match(out.build, /^[0-9a-f]{12}$/);
  assert.equal(out.keyChecked, true);
  assert.ok(out.results.every((r) => r.status === 'pass'), JSON.stringify(out.results));
  assert.equal(byName(out, 'key leak').status, 'pass');
  assert.deepEqual(out.results.map((r) => r.name), [
    'board page', 'static cache header', 'health', 'stations', 'departures EMBR',
    'advisories', 'elevators', 'unknown station', 'api 404', 'settings removed', 'key leak',
  ]);
});

test('no trains is a warning, not a failure', async () => {
  const base = await startApp({ etd: () => etdEmpty });
  const out = await runChecks(base, { key: KEY });
  assert.equal(out.ok, true);
  assert.equal(byName(out, 'departures EMBR').status, 'warn');
  assert.match(byName(out, 'departures EMBR').detail, /overnight/);
});

test('mock server fails the health check', async () => {
  const base = await listen(createApp({ mock: true, deploymentId: '' }));
  const out = await runChecks(base);
  assert.equal(out.ok, false);
  assert.equal(byName(out, 'health').status, 'fail');
  assert.equal(out.keyChecked, false);
});

test('a body echoing the key fails the leak check, names the path, never prints the key', async () => {
  const base = await startStub((p) => (p === '/api/advisories' ? [200, {}, { advisories: [], url: `https://api.bart.gov/?key=${KEY}` }] : null));
  const out = await runChecks(base, { key: KEY });
  assert.equal(out.ok, false);
  const leak = byName(out, 'key leak');
  assert.equal(leak.status, 'fail');
  assert.match(leak.detail, /\/api\/advisories/);
  assert.ok(!JSON.stringify(out).includes(KEY));
});

test('a header carrying the key fails the leak check', async () => {
  const base = await startStub((p) => (p === '/api/elevators' ? [200, { 'x-debug': `key=${KEY}` }, { outages: [] }] : null));
  const out = await runChecks(base, { key: KEY });
  assert.equal(byName(out, 'key leak').status, 'fail');
  assert.match(byName(out, 'key leak').detail, /\/api\/elevators/);
});

test('/api/settings answering 200 fails', async () => {
  const base = await startStub((p) => (p === '/api/settings' ? [200, {}, { theme: 'dark' }] : null));
  const out = await runChecks(base, { key: KEY });
  assert.equal(out.ok, false);
  assert.equal(byName(out, 'settings removed').status, 'fail');
  assert.equal(byName(out, 'key leak').status, 'pass');
});

test('stub with all correct answers passes; snapshot stations (updatedAt null) fail', async () => {
  assert.equal((await runChecks(await startStub())).ok, true);
  const base = await startStub((p) => (p === '/api/stations' ? [200, {}, { stations: [{ abbr: 'EMBR' }], updatedAt: null }] : null));
  const out = await runChecks(base);
  assert.equal(byName(out, 'stations').status, 'fail');
});

test('unreachable URL: ok false, every check fails, no throw', async () => {
  // Port 1 is on fetch's blocked-port list: a deterministic network error, no port reuse races.
  const out = await runChecks('http://127.0.0.1:1', { key: KEY, timeoutMs: 2000 });
  assert.equal(out.ok, false);
  assert.equal(out.build, null);
  assert.ok(out.results.filter((r) => r.name !== 'key leak').every((r) => r.status === 'fail' && /network error|timed out/.test(r.detail)));
});

test('injected fetch that throws is a failed check, not a crash', async () => {
  const refused = async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }) }); };
  const out = await runChecks('https://example.invalid', { fetch: refused });
  assert.equal(out.ok, false);
  assert.equal(out.results.length, 11);
  assert.ok(out.results.slice(0, 10).every((r) => r.status === 'fail' && r.detail === 'network error (ECONNREFUSED)'));
});

test('base URL: trailing slash normalized, non-http(s) rejected', async () => {
  assert.equal(normalizeBaseUrl('https://x.vercel.app/'), 'https://x.vercel.app');
  assert.equal(normalizeBaseUrl('http://127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(normalizeBaseUrl('https://x.vercel.app/?v=1'), 'https://x.vercel.app');
  assert.equal(normalizeBaseUrl('https://x.vercel.app/#top'), 'https://x.vercel.app');
  assert.equal(normalizeBaseUrl('https://x.vercel.app/board//?a=b#c'), 'https://x.vercel.app/board');
  await assert.rejects(runChecks('ftp://x.example'), TypeError);
  await assert.rejects(runChecks('not a url'), TypeError);
});

test('no key: key leak is a warning that says it was skipped; still ok', async () => {
  const out = await runChecks(await startStub());
  assert.equal(out.ok, true);
  assert.equal(out.keyChecked, false);
  assert.deepEqual(byName(out, 'key leak'), { name: 'key leak', status: 'warn', detail: 'skipped: BART_API_KEY not set' });
  const empty = await runChecks(await startStub(), { key: '' });
  assert.equal(byName(empty, 'key leak').status, 'warn');
});

test('redirects are not followed: the 3xx fails its check and its Location is scanned', async () => {
  const base = await startStub((p) => (p === '/' ? [302, { location: `https://evil.example/?key=${KEY}` }, ''] : null));
  const out = await runChecks(base, { key: KEY });
  assert.equal(byName(out, 'board page').status, 'fail');
  assert.match(byName(out, 'board page').detail, /HTTP 302/);
  assert.equal(byName(out, 'key leak').status, 'fail');
  assert.match(byName(out, 'key leak').detail, /in the response of \/(,|$)/);
  assert.ok(!JSON.stringify(out).includes(KEY));
});

test('extras: 502 is a warning, other errors and bad shapes fail', async () => {
  let out = await runChecks(await startStub((p) => (p === '/api/advisories' ? [502, {}, { error: 'upstream_unavailable' }] : null)));
  assert.equal(out.ok, true);
  assert.deepEqual(byName(out, 'advisories'), { name: 'advisories', status: 'warn', detail: 'BART feed unavailable; optional extra' });

  out = await runChecks(await startStub((p) => (p === '/api/elevators' ? [502, {}, { error: 'upstream_unavailable' }] : null)));
  assert.equal(byName(out, 'elevators').status, 'warn');

  out = await runChecks(await startStub((p) => (p === '/api/elevators' ? [500, {}, { error: 'internal' }] : null)));
  assert.equal(out.ok, false);
  assert.equal(byName(out, 'elevators').status, 'fail');

  out = await runChecks(await startStub((p) => (p === '/api/advisories' ? [200, {}, { advisories: 'none' }] : null)));
  assert.equal(byName(out, 'advisories').status, 'fail');
  assert.match(byName(out, 'advisories').detail, /not an array/);

  out = await runChecks(await startStub((p) => (p === '/api/elevators' ? [200, { 'content-type': 'text/html' }, '<html>'] : null)));
  assert.equal(byName(out, 'elevators').status, 'fail');
});

test('error paths: unknown station and api 404 must be 404, and their bodies are scanned', async () => {
  let out = await runChecks(await startStub((p) => (p === '/api/departures/ZZZZ' ? [200, {}, { platforms: [] }] : null)));
  assert.equal(byName(out, 'unknown station').status, 'fail');

  out = await runChecks(await startStub((p) => (p === '/api/nope' ? [404, { 'content-type': 'text/html' }, 'Not Found'] : null)));
  assert.equal(byName(out, 'api 404').status, 'fail');
  assert.match(byName(out, 'api 404').detail, /not JSON/);

  out = await runChecks(await startStub((p) => (p === '/api/departures/ZZZZ' ? [404, {}, { error: 'unknown_station', debug: KEY }] : null)), { key: KEY });
  assert.equal(byName(out, 'unknown station').status, 'pass');
  assert.equal(byName(out, 'key leak').status, 'fail');
  assert.match(byName(out, 'key leak').detail, /\/api\/departures\/ZZZZ/);
});
