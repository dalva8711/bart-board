import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../../server/app.js';

let server;
let base;

before(async () => {
  server = createApp({ mock: true }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('GET /api/health reports ok, version and mock flag', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.match(body.version, /^\d+\.\d+\.\d+$/);
  assert.equal(body.mock, true);
  assert.ok(!Number.isNaN(Date.parse(body.time)));
  assert.deepEqual(Object.keys(body.upstream).sort(), ['lastError', 'lastErrorAt', 'lastSuccessAt']);
});

test('serves the board page at /', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /<title>BART Board<\/title>/);
});

test('never serves dotfiles such as .env', async () => {
  const res = await fetch(`${base}/../.env`);
  assert.notEqual(res.status, 200);
  const res2 = await fetch(`${base}/.env`);
  assert.notEqual(res2.status, 200);
});
