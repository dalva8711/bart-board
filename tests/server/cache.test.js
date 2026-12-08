import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache } from '../../server/cache.js';

function setup(opts = {}) {
  let t = 1000;
  const cache = createCache({ ttlMs: 20_000, now: () => t, ...opts });
  let calls = 0;
  const loader = (impl) => async () => { calls++; return impl(calls); };
  return { cache, loader, calls: () => calls, advance: (ms) => { t += ms; } };
}

test('two calls within the TTL load once', async () => {
  const s = setup();
  const l = s.loader((n) => `v${n}`);
  const a = await s.cache.get('k', l);
  s.advance(19_999);
  const b = await s.cache.get('k', l);
  assert.equal(s.calls(), 1);
  assert.deepEqual(b, { value: 'v1', fetchedAt: 1000, stale: false });
  assert.deepEqual(a, b);
});

test('parallel calls coalesce into one load', async () => {
  const s = setup();
  const l = s.loader(async () => { await new Promise((r) => setTimeout(r, 10)); return 'x'; });
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => s.cache.get('k', l)));
  assert.equal(s.calls(), 1);
  assert.ok(results.every((r) => r.value === 'x'));
});

test('reloads after the TTL', async () => {
  const s = setup();
  const l = s.loader((n) => `v${n}`);
  await s.cache.get('k', l);
  s.advance(20_000);
  const r = await s.cache.get('k', l);
  assert.equal(s.calls(), 2);
  assert.equal(r.value, 'v2');
  assert.equal(r.fetchedAt, 21_000);
});

test('failure after success serves last good as stale with the original fetchedAt', async () => {
  const s = setup();
  await s.cache.get('k', s.loader(() => 'good'));
  s.advance(20_000);
  const r = await s.cache.get('k', s.loader(() => { throw new Error('down'); }));
  assert.deepEqual(r, { value: 'good', fetchedAt: 1000, stale: true });
});

test('back-off: no new attempt within a TTL after a failure, then retries and recovers', async () => {
  const s = setup();
  await s.cache.get('k', s.loader(() => 'good'));
  s.advance(20_000);
  const bad = s.loader(() => { throw new Error('down'); });
  await s.cache.get('k', bad); // call 2 fails
  s.advance(19_000);
  const r = await s.cache.get('k', bad);
  assert.equal(s.calls(), 2);
  assert.equal(r.stale, true);
  s.advance(1_000);
  const ok = await s.cache.get('k', s.loader(() => 'back'));
  assert.equal(s.calls(), 3);
  assert.deepEqual(ok, { value: 'back', fetchedAt: 41_000, stale: false });
});

test('failure with no history throws, and also backs off', async () => {
  const s = setup();
  const bad = s.loader(() => { throw new Error('down'); });
  await assert.rejects(s.cache.get('k', bad), /down/);
  await assert.rejects(s.cache.get('k', bad), /down/);
  assert.equal(s.calls(), 1);
  s.advance(20_000);
  await assert.rejects(s.cache.get('k', bad), /down/);
  assert.equal(s.calls(), 2);
});

test('keys are independent; failureTtlMs is configurable', async () => {
  const s = setup({ failureTtlMs: 5_000 });
  const bad = s.loader(() => { throw new Error('x'); });
  await assert.rejects(s.cache.get('a', bad));
  const b = await s.cache.get('b', s.loader(() => 'b'));
  assert.equal(b.value, 'b');
  s.advance(5_000);
  await assert.rejects(s.cache.get('a', bad));
  assert.equal(s.calls(), 3);
});
