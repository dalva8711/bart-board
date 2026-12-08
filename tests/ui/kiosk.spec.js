// Phase 5 specs: iPad kiosk hardening. Home Screen meta/manifest/icons, reconnect backoff,
// reload on a new build, the nightly 03:30 Pacific reload, the anti-burn-in pixel shift and
// gesture blocking. WebKit at both iPad Air landscape sizes, mock server on 8181.
// Deterministic: every timing test uses page.clock (paused) and page.route; no real sleeps
// beyond letting in-flight requests finish.
import {
  test, expect, API, POLL_MS, advance, openWithClock, payload, stressPlatforms, expectNoOverflow,
} from './helpers.js';

const HEALTH = '**/api/health';
const HEALTH_MS = 300_000;
const BACKOFF = [2_000, 4_000, 8_000, 15_000, 30_000, 60_000];

/** Records the fake-clock time of every /api/departures fetch and every page unload (sessionStorage survives reloads). */
async function instrument(page) {
  await page.addInitScript(() => {
    const loads = Number(sessionStorage.getItem('__loads') ?? 0) + 1;
    sessionStorage.setItem('__loads', String(loads));
    window.__depTimes = [];
    const orig = window.fetch;
    window.fetch = function (input, init) {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/api/departures/')) window.__depTimes.push(Date.now());
      return orig.call(this, input, init);
    };
    addEventListener('pagehide', () => {
      const prev = JSON.parse(sessionStorage.getItem('__unloads') ?? '[]');
      prev.push(Date.now());
      sessionStorage.setItem('__unloads', JSON.stringify(prev));
    });
  });
}

const loads = (page) => page.evaluate(() => Number(sessionStorage.getItem('__loads')));
const unloads = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('__unloads') ?? '[]'));
const depTimes = (page) => page.evaluate(() => window.__depTimes);

/** A /api/health stub whose `build` (or failure) is chosen per call by `answer(n)` (n = 1-based call count). */
async function stubHealth(page, answer) {
  const h = { calls: 0 };
  await page.route(HEALTH, (route) => {
    h.calls++;
    const a = answer(h.calls);
    if (a === 'abort') return route.abort();
    if (typeof a === 'number') return route.fulfill({ status: a, json: { error: 'x' } });
    return route.fulfill({ json: { ok: true, version: '0.1.0', build: a, mock: true, time: new Date().toISOString(), upstream: {} } });
  });
  return h;
}

/** Fast static departures (no mock-server round trip), so long fake-time runs stay quick. */
const stubDepartures = (page) =>
  page.route(API, (route) => route.fulfill({ json: payload(stressPlatforms()) }));

/** Steps the paused clock in small increments, settling only when a new departures request appeared. */
async function stepUntil(page, api, ms, step = 200) {
  for (let done = 0; done < ms; done += step) {
    const before = api.count();
    await page.clock.runFor(Math.min(step, ms - done));
    if (api.count() !== before) await api.settle();
  }
}

/** Reads #app's translate from its computed transform matrix. */
const appShift = (page) => page.locator('#app').evaluate((e) => {
  const t = getComputedStyle(e).transform;
  if (t === 'none') return { x: 0, y: 0, raw: t };
  const m = new DOMMatrixReadOnly(t);
  return { x: m.m41, y: m.m42, raw: t, linear: [m.a, m.b, m.c, m.d] };
});

// ---------- Home Screen web app ----------

test.describe('Home Screen meta, manifest and icons', () => {
  test('head has the web-app meta tags, manifest link and apple-touch-icon', async ({ page }) => {
    await page.goto('/');
    const meta = (name) => page.locator(`meta[name="${name}"]`).getAttribute('content');
    expect(await meta('apple-mobile-web-app-capable')).toBe('yes');
    expect(await meta('mobile-web-app-capable')).toBe('yes');
    expect(await meta('apple-mobile-web-app-status-bar-style')).toBe('black-translucent');
    expect(await meta('apple-mobile-web-app-title')).toBe('BART');
    expect(await meta('theme-color')).toMatch(/^#[0-9a-fA-F]{3,8}$/);
    const vp = await meta('viewport');
    expect(vp).toContain('maximum-scale=1');
    expect(vp).toContain('viewport-fit=cover');
    expect(await page.locator('link[rel="manifest"]').getAttribute('href')).toBe('manifest.json');
    expect(await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')).toBe('icon-180.png');
  });

  test('manifest and icons are served with 200, the right types and no-cache', async ({ request }) => {
    const m = await request.get('/manifest.json');
    expect(m.status()).toBe(200);
    expect(m.headers()['content-type']).toMatch(/^application\/(manifest\+)?json/);
    expect(m.headers()['cache-control']).toBe('no-cache');
    const manifest = await m.json();
    expect(manifest).toMatchObject({ display: 'standalone', orientation: 'landscape', start_url: '/' });
    expect(manifest.short_name).toBe('BART');

    const svg = await request.get('/icon.svg');
    expect(svg.status()).toBe(200);
    expect(svg.headers()['content-type']).toMatch(/^image\/svg\+xml/);

    for (const size of [180, 192, 512]) {
      const res = await request.get(`/icon-${size}.png`);
      expect(res.status(), `icon-${size}.png`).toBe(200);
      expect(res.headers()['content-type']).toBe('image/png');
      const buf = await res.body();
      expect(buf.subarray(1, 4).toString('latin1'), 'PNG signature').toBe('PNG');
      expect([buf.readUInt32BE(16), buf.readUInt32BE(20)], `icon-${size}.png IHDR size`).toEqual([size, size]);
    }
    // Every icon the manifest lists exists.
    for (const icon of manifest.icons) expect((await request.get(`/${icon.src}`)).status(), icon.src).toBe(200);
  });

  test('/api/health has a 12-hex build id', async ({ request }) => {
    const h = await (await request.get('/api/health')).json();
    expect(h.build).toMatch(/^[0-9a-f]{12}$/);
  });
});

// ---------- Reconnect backoff ----------

test.describe('server unreachable: backoff and recovery', () => {
  test('last data stays, footer red, retries at 2/4/8/15/30 s (±10 %), recovery on the next attempt', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await instrument(page);
    await openWithClock(page, api, '/?theme=dark');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    const rowsBefore = await page.locator('#board .row').count();
    expect(rowsBefore).toBeGreaterThan(0);

    await page.route(API, (route) => route.abort());
    await stepUntil(page, api, POLL_MS); // the regular poll fails -> attempt 0
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'offline');
    await expect(page.locator('#status')).toHaveText(/^Offline · last update \d{1,2}:\d{2} [AP]M$/);
    expect(await page.locator('#status').evaluate((e) => getComputedStyle(e).color)).toBe('rgb(255, 92, 92)');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    expect(await page.locator('#board .row').count()).toBe(rowsBefore);

    // Five more failed attempts: gaps should be 2, 4, 8, 15, 30 s (each ±10 %).
    await stepUntil(page, api, 2_200 + 4_400 + 8_800 + 16_500 + 33_000);
    const t = await depTimes(page);
    const failedStart = t.length - 6;
    const gaps = t.slice(failedStart).slice(1).map((v, i) => v - t[failedStart + i]);
    test.info().annotations.push({ type: 'backoff gaps (ms)', description: JSON.stringify(gaps) });
    expect(gaps.length).toBe(5);
    gaps.forEach((g, i) => {
      expect(g, `gap ${i}`).toBeGreaterThanOrEqual(BACKOFF[i] * 0.9 - 200);
      expect(g, `gap ${i}`).toBeLessThanOrEqual(BACKOFF[i] * 1.1 + 200);
    });
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');

    // Restore: the next attempt (60 s ±10 %) succeeds and the footer turns fresh.
    await page.unroute(API);
    const lastFail = t[t.length - 1];
    await stepUntil(page, api, 66_500);
    const t2 = await depTimes(page);
    const recovery = t2.find((v) => v > lastFail);
    expect(recovery - lastFail).toBeGreaterThanOrEqual(BACKOFF[5] * 0.9 - 200);
    expect(recovery - lastFail).toBeLessThanOrEqual(BACKOFF[5] * 1.1 + 200);
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'fresh');

    // Back to the steady 15 s cadence.
    await stepUntil(page, api, 31_000);
    const t3 = (await depTimes(page)).filter((v) => v >= recovery);
    expect(t3.length).toBeGreaterThanOrEqual(3);
    expect(t3[1] - t3[0]).toBe(POLL_MS);
    expect(t3[2] - t3[1]).toBe(POLL_MS);
  });

  test('the online event retries right away while offline', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await instrument(page);
    await openWithClock(page, api);
    await page.route(API, (route) => route.abort());
    await stepUntil(page, api, POLL_MS + 2_300 + 4_500); // into the 8 s wait
    await page.unroute(API);
    const before = api.count();
    await page.evaluate(() => dispatchEvent(new Event('online')));
    await api.settle();
    expect(api.count()).toBe(before + 1);
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'fresh');
  });

  test('upstream failures (502) keep the 15 s cadence', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await instrument(page);
    await openWithClock(page, api);
    await page.route(API, (route) => route.fulfill({ status: 502, json: { error: 'upstream_unavailable' } }));
    await stepUntil(page, api, 3 * POLL_MS + 100, 500);
    const t = await depTimes(page);
    const gaps = t.slice(1).map((v, i) => v - t[i]);
    expect(gaps.every((g) => g === POLL_MS), JSON.stringify(gaps)).toBe(true);
  });
});

// ---------- Reload on a new build ----------

test.describe('reload on a new build', () => {
  test('health returns a different build -> the page reloads', async ({ page, api }) => {
    await instrument(page);
    const h = await stubHealth(page, (n) => (n === 1 ? 'aaaaaaaaaaaa' : 'bbbbbbbbbbbb'));
    await stubDepartures(page);
    await openWithClock(page, api);
    await expect.poll(() => h.calls).toBe(1);
    expect(await loads(page)).toBe(1);
    await page.evaluate(() => { window.__marker = true; });

    const reloaded = page.waitForEvent('load');
    await advance(page, api, HEALTH_MS + 1_000, 5_000);
    await reloaded;
    expect(await loads(page)).toBe(2);
    expect(await page.evaluate(() => window.__marker)).toBeUndefined();
    expect(h.calls, 'check + gate fetch before the reload').toBeGreaterThanOrEqual(3);
  });

  test('same build -> no reload', async ({ page, api }) => {
    await instrument(page);
    const h = await stubHealth(page, () => 'aaaaaaaaaaaa');
    await stubDepartures(page);
    await openWithClock(page, api);
    await advance(page, api, 2 * HEALTH_MS + 1_000, 5_000);
    expect(h.calls).toBeGreaterThanOrEqual(3);
    expect(await loads(page)).toBe(1);
  });

  test('health failing (abort and 500) -> no reload', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/health');
    await instrument(page);
    const h = await stubHealth(page, (n) => (n === 1 ? 'aaaaaaaaaaaa' : n % 2 ? 500 : 'abort'));
    await stubDepartures(page);
    await openWithClock(page, api);
    await advance(page, api, 3 * HEALTH_MS + 1_000, 5_000);
    expect(h.calls).toBeGreaterThanOrEqual(4);
    expect(await loads(page)).toBe(1);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
  });

  test('new build but the gating health fetch fails -> no reload until a later check succeeds', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/health');
    await instrument(page);
    // 1: boot build, 2: new build (check), 3: gate fails, 4+: new build and gate OK.
    const h = await stubHealth(page, (n) => (n === 1 ? 'aaaaaaaaaaaa' : n === 3 ? 'abort' : 'bbbbbbbbbbbb'));
    await stubDepartures(page);
    await openWithClock(page, api);
    await advance(page, api, HEALTH_MS + 1_000, 5_000);
    expect(h.calls).toBe(3);
    expect(await loads(page)).toBe(1);
    const reloaded = page.waitForEvent('load');
    await advance(page, api, HEALTH_MS, 5_000);
    await reloaded;
    expect(await loads(page)).toBe(2);
  });
});

// ---------- Nightly reload ----------

test.describe('nightly reload at 03:30 Pacific', () => {
  /** Installs the clock at `start` (Pacific wall time on 2026-12-08, PST), loads, fast-forwards to `until`. */
  async function openAt(page, api, start) {
    const t0 = new Date(`2026-12-08T${start}-08:00`).getTime();
    await page.clock.install({ time: t0 });
    await page.clock.pauseAt(t0 + 1000);
    await page.goto('/');
    await api.settle();
    return t0;
  }

  test('loaded 02:00, uptime >= 1 h -> reloads at 03:30', async ({ page, api }) => {
    await instrument(page);
    await stubHealth(page, () => 'aaaaaaaaaaaa');
    await stubDepartures(page);
    await openAt(page, api, '02:00:00');
    expect(await loads(page)).toBe(1);
    // Jump to 03:29:00 (timers fire at most once), then walk across the boundary.
    await page.clock.fastForward(new Date('2026-12-08T03:29:00-08:00').getTime() - new Date('2026-12-08T02:00:01-08:00').getTime());
    await api.settle();
    await advance(page, api, 50_000, 1_000); // 03:29:50
    expect(await loads(page), 'no reload before 03:30').toBe(1);
    const reloaded = page.waitForEvent('load');
    await advance(page, api, 15_000, 1_000); // 03:30:05
    await reloaded;
    expect(await loads(page)).toBe(2);
    const [at] = await unloads(page);
    const boundary = new Date('2026-12-08T03:30:00-08:00').getTime();
    expect(at).toBeGreaterThanOrEqual(boundary);
    expect(at).toBeLessThanOrEqual(boundary + 3_000);
  });

  test('loaded 03:00 (uptime < 1 h at 03:30) -> no reload through 03:40', async ({ page, api }) => {
    await instrument(page);
    await stubHealth(page, () => 'aaaaaaaaaaaa');
    await stubDepartures(page);
    await openAt(page, api, '03:00:00');
    await page.clock.fastForward(29 * 60_000);
    await api.settle();
    await advance(page, api, 10 * 60_000, 5_000); // ~03:39
    expect(await loads(page)).toBe(1);
  });

  test('nightly reload is held while the server is unreachable', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/health');
    await instrument(page);
    await stubHealth(page, (n) => (n === 1 ? 'aaaaaaaaaaaa' : 'abort'));
    await stubDepartures(page);
    await openAt(page, api, '02:00:00');
    await page.clock.fastForward(89 * 60_000);
    await api.settle();
    await advance(page, api, 3 * 60_000, 5_000); // 03:32
    expect(await loads(page)).toBe(1);
  });
});

// ---------- Pixel shift ----------

test.describe('anti-burn-in pixel shift', () => {
  test('after 3 min #app is translated within ±2 px; all 9 steps stay in bounds and fit', async ({ page, api }) => {
    await stubDepartures(page);
    await openWithClock(page, api);
    const s0 = await appShift(page);
    expect([s0.x, s0.y]).toEqual([0, 0]);
    const seen = new Set();
    for (let step = 1; step <= 9; step++) {
      await page.clock.runFor(180_000);
      await api.settle();
      const s = await appShift(page);
      expect(s.linear ?? [1, 0, 0, 1], 'pure translate').toEqual([1, 0, 0, 1]);
      expect(Math.abs(s.x), `step ${step} x (${s.raw})`).toBeLessThanOrEqual(2);
      expect(Math.abs(s.y), `step ${step} y (${s.raw})`).toBeLessThanOrEqual(2);
      if (step === 1) expect(s.x !== 0 || s.y !== 0, 'moved after 3 min').toBe(true);
      seen.add(`${s.x},${s.y}`);
      const out = await page.evaluate(() => [...document.querySelectorAll('#header, #board, #status')]
        .filter((e) => { const b = e.getBoundingClientRect(); return b.left < 0 || b.top < 0 || b.right > innerWidth || b.bottom > innerHeight; })
        .map((e) => e.id));
      expect(out, `step ${step}: outside viewport`).toEqual([]);
      await expectNoOverflow(page);
    }
    expect(seen.size, 'distinct offsets over a cycle').toBe(9);
    expect(seen.has('0,0'), 'cycle returns to center').toBe(true);
  });

  test('the long-press still opens settings after a shift; the sheet is not shifted', async ({ page, api }) => {
    await openWithClock(page, api);
    await page.clock.runFor(180_000);
    await api.settle();
    const vp = page.viewportSize();
    await page.mouse.move(vp.width / 2, vp.height / 2);
    await page.mouse.down();
    await page.clock.runFor(1500);
    await page.mouse.up();
    await expect(page.locator('#settings')).toHaveAttribute('open', '');
    const t = await page.locator('#settings').evaluate((e) => getComputedStyle(e).transform);
    expect(['none', 'matrix(1, 0, 0, 1, 0, 0)']).toContain(t);
  });
});

// ---------- Gestures and wake lock ----------

test.describe('gestures and wake lock', () => {
  test('html/body: overscroll-behavior none, touch-action none; pinch gestures cancelled', async ({ page }) => {
    await page.goto('/');
    for (const sel of ['html', 'body']) {
      const s = await page.locator(sel).evaluate((e) => {
        const c = getComputedStyle(e);
        return { ob: c.overscrollBehavior || `${c.overscrollBehaviorX} ${c.overscrollBehaviorY}`, ta: c.touchAction };
      });
      expect(s.ob, `${sel} overscroll-behavior`).toMatch(/^none( none)?$/);
      expect(s.ta, `${sel} touch-action`).toBe('none');
    }
    const prevented = await page.evaluate(() => ['gesturestart', 'gesturechange'].map((type) => {
      const e = new Event(type, { cancelable: true, bubbles: true });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    }));
    expect(prevented).toEqual([true, true]);
  });

  test('no wakeLock API -> no errors', async ({ page }) => {
    await page.addInitScript(() => {
      try { Object.defineProperty(Navigator.prototype, 'wakeLock', { get: () => undefined, configurable: true }); } catch { /* ignore */ }
    });
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
  });

  test('wakeLock.request rejecting -> no errors; it retries on the first pointerdown', async ({ page }) => {
    await page.addInitScript(() => {
      window.__wl = 0;
      Object.defineProperty(Navigator.prototype, 'wakeLock', {
        configurable: true,
        get: () => ({ request: () => { window.__wl++; return Promise.reject(new DOMException('nope', 'NotAllowedError')); } }),
      });
    });
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect.poll(() => page.evaluate(() => window.__wl)).toBe(1);
    await page.mouse.click(10, 10);
    await expect.poll(() => page.evaluate(() => window.__wl)).toBe(2);
  });

  test('wakeLock granted once, re-requested after release', async ({ page }) => {
    await page.addInitScript(() => {
      window.__wl = 0;
      window.__locks = [];
      Object.defineProperty(Navigator.prototype, 'wakeLock', {
        configurable: true,
        get: () => ({ request: async () => { window.__wl++; const l = new EventTarget(); window.__locks.push(l); return l; } }),
      });
    });
    await page.goto('/');
    await expect.poll(() => page.evaluate(() => window.__wl)).toBe(1);
    await page.mouse.click(10, 10); // already held: no second request
    expect(await page.evaluate(() => window.__wl)).toBe(1);
    await page.evaluate(() => window.__locks[0].dispatchEvent(new Event('release')));
    await expect.poll(() => page.evaluate(() => window.__wl), { timeout: 4000 }).toBe(2);
  });
});
