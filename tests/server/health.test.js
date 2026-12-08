import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp, computeBuild } from '../../server/app.js';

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
  assert.match(body.build, /^[0-9a-f]{12}$/);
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

test('static files are sent with Cache-Control: no-cache', async () => {
  for (const file of ['/', '/board.js', '/styles.css']) {
    const res = await fetch(`${base}${file}`);
    assert.equal(res.status, 200, file);
    assert.equal(res.headers.get('cache-control'), 'no-cache', file);
  }
});

test('build changes when a file under the public dir changes', async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bart-public-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(path.join(dir, 'sub'));
  writeFileSync(path.join(dir, 'index.html'), '<title>x</title>');
  writeFileSync(path.join(dir, 'sub', 'a.css'), 'body{color:red}');
  const first = computeBuild(dir);
  assert.match(first, /^[0-9a-f]{12}$/);
  assert.equal(computeBuild(dir), first, 'stable for unchanged files');
  writeFileSync(path.join(dir, 'sub', 'a.css'), 'body{color:blue}');
  const second = computeBuild(dir);
  assert.notEqual(second, first);
  writeFileSync(path.join(dir, '.DS_Store'), 'junk');
  writeFileSync(path.join(dir, 'sub', 'Thumbs.db'), 'junk');
  writeFileSync(path.join(dir, 'sub', 'a.css~'), 'junk');
  assert.equal(computeBuild(dir), second, 'OS and editor junk files do not change the build');
  assert.equal(computeBuild(path.join(dir, 'missing')), 'unknown');

  const srv = createApp({ mock: true, publicDir: dir }).listen(0, '127.0.0.1');
  t.after(() => srv.close());
  await new Promise((resolve) => srv.once('listening', resolve));
  const body = await (await fetch(`http://127.0.0.1:${srv.address().port}/api/health`)).json();
  assert.equal(body.build, second);
});
