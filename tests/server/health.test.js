import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp, computeBuild } from '../../server/app.js';

const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

let server;
let base;

before(async () => {
  server = createApp({ mock: true, deploymentId: '' }).listen(0, '127.0.0.1');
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

  const srv = createApp({ mock: true, publicDir: dir, deploymentId: '' }).listen(0, '127.0.0.1');
  t.after(() => srv.close());
  await new Promise((resolve) => srv.once('listening', resolve));
  const body = await (await fetch(`http://127.0.0.1:${srv.address().port}/api/health`)).json();
  assert.equal(body.build, second);
});

async function healthBuild(opts) {
  const srv = createApp({ mock: true, ...opts }).listen(0, '127.0.0.1');
  await new Promise((resolve) => srv.once('listening', resolve));
  try {
    return (await (await fetch(`http://127.0.0.1:${srv.address().port}/api/health`)).json()).build;
  } finally {
    srv.close();
  }
}

test('on Vercel the build comes from the deployment id: 12 hex, stable, new per deploy', async () => {
  const a = await healthBuild({ deploymentId: 'dpl_test_A' });
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(await healthBuild({ deploymentId: 'dpl_test_A' }), a, 'deterministic');
  const b = await healthBuild({ deploymentId: 'dpl_test_B' });
  assert.match(b, /^[0-9a-f]{12}$/);
  assert.notEqual(b, a, 'a new deploy gives a new build');
  // The deployment id wins even if the public dir is unreadable (as inside a Vercel function).
  assert.equal(await healthBuild({ deploymentId: 'dpl_test_A', publicDir: path.join(repoRoot, 'missing') }), a);
  const local = computeBuild(path.join(repoRoot, 'public'));
  assert.notEqual(a, local);
  assert.equal(await healthBuild({ deploymentId: '' }), local, 'no deployment id: hash of public/');
});

test('root index.js default-exports an Express app and opens no port', async () => {
  // A child process that imports the entry must exit on its own: a listening server would keep it alive.
  const script = "const m = await import('./index.js'); const a = m.default;"
    + " console.log(JSON.stringify({ type: typeof a, listen: typeof a.listen, use: typeof a.use }));";
  const env = { ...process.env, BART_API_KEY: '' };
  delete env.VERCEL_DEPLOYMENT_ID;
  const stdout = await new Promise((resolve, reject) => {
    execFile(process.execPath, ['--input-type=module', '-e', script], { cwd: repoRoot, env, timeout: 10_000 }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });
  assert.deepEqual(JSON.parse(stdout.trim()), { type: 'function', listen: 'function', use: 'function' });
});
