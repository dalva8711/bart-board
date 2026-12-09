// Phase 3 specs: hidden long-press settings sheet, station switch, filter/times, persistence,
// URL overrides, auto-close. WebKit at both iPad Air landscape sizes, mock server on 8181.
//
// Settings are localStorage-only (docs/phases/VERCEL-PREP.md): a tap writes { settings } under
// bartBoard.settings.v1, and the auto `noSettingsRequests` fixture (helpers.js) fails any test
// that makes a request to /api/settings. Every test gets a fresh browser context, so storage
// never leaks between tests.
import {
  test, expect, API, DEFAULTS, STORAGE_KEY, advance, openWithClock,
  dep, payload, stressPlatforms, expectNoOverflow, expectFontFloor, routeAdvisories,
} from './helpers.js';

const sheet = (page) => page.locator('#settings');
const body = (page) => page.locator('body');

/** Holds the primary pointer still for `ms` (fake clock), optionally moving `moveBy` px first. */
async function longPress(page, ms = 1500, { moveBy = 0 } = {}) {
  const vp = page.viewportSize();
  const x = Math.round(vp.width / 2);
  const y = Math.round(vp.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  if (moveBy) await page.mouse.move(x + moveBy, y);
  await page.clock.runFor(ms);
  await page.mouse.up();
}

/** Long-press, then wait until the sheet is open and the 50 mock stations are listed. */
async function openPanel(page) {
  await longPress(page);
  await expect(sheet(page)).toHaveAttribute('open', '');
  await expect(page.locator('.station-option')).toHaveCount(50);
}

const readLocal = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), STORAGE_KEY);

/** Seeds localStorage before the app's scripts run (first navigation only). */
async function seedLocal(page, rec) {
  await page.addInitScript(([k, v]) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.setItem(k, v);
  }, [STORAGE_KEY, JSON.stringify(rec)]);
}

/** Every station gets a stress board named "Board <ABBR>" (so times/filters are visible anywhere). */
async function stubAllStations(page, platforms = stressPlatforms) {
  await page.route(API, (route) => {
    const abbr = route.request().url().split('/').pop();
    return route.fulfill({ json: payload(platforms(), { name: `Board ${abbr}`, abbr }) });
  });
}

const s = (over) => ({ ...DEFAULTS, ...over });

/** The stored record is exactly { settings: want } (the current format, no savedAt/pending). */
async function expectSaved(page, want) {
  await expect.poll(() => readLocal(page)).toEqual({ settings: want });
}

// ---------- Long-press ----------

test.describe('long-press opens the sheet', () => {
  test('closed sheet adds no visible elements; 1.5 s hold opens it; the release taps nothing', async ({ page, api }) => {
    await openWithClock(page, api);
    await expect(body(page)).toHaveAttribute('data-state', 'board');
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await expect(page.locator('#settings')).toBeHidden();
    // Controls only exist after the first open.
    await expect(page.locator('#settings-search, .station-option, .filter-option, .times-option, #settings-done')).toHaveCount(0);
    await openPanel(page);
    await expect(page.locator('#settings-search')).toBeVisible();
    await expect(page.locator('#settings-done')).toBeVisible();
    expect(await readLocal(page), 'the release of the opening press must not hit a control').toBeNull();
    await expect(page.locator('.station-option[data-abbr="EMBR"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('.filter-option[data-filter="all"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.times-option[data-times="3"]')).toHaveAttribute('aria-pressed', 'true');
  });

  test('a 1 s hold does not open it', async ({ page, api }) => {
    await openWithClock(page, api);
    await longPress(page, 1000);
    await page.clock.runFor(2000); // released: the timer must be gone
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
  });

  test('a hold that moves 30 px does not open it (10 px still does)', async ({ page, api }) => {
    await openWithClock(page, api);
    await longPress(page, 1500, { moveBy: 30 });
    await page.clock.runFor(500);
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await longPress(page, 1500, { moveBy: 10 });
    await expect(sheet(page)).toHaveAttribute('open', '');
  });

  test('works in the unknown state (?station=ZZZZ) and choosing a station leaves it', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    await openWithClock(page, api, '/?station=ZZZZ');
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
    await openPanel(page);
    await page.locator('.station-option[data-abbr="EMBR"]').click();
    await api.settle();
    await expect(body(page)).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    expect(new URL(page.url()).search).toBe('');
  });

  test('portrait: a long-press does not open the sheet', async ({ page, api }) => {
    await page.setViewportSize({ width: 820, height: 1180 });
    await openWithClock(page, api);
    await longPress(page);
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
  });
});

// ---------- Station switch ----------

test.describe('choosing a station', () => {
  test('search "12th", tap 12TH: the next request is for 12TH, name and empty state show, saved locally', async ({ page, api }) => {
    await openWithClock(page, api);
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    await openPanel(page);
    await page.locator('#settings-search').fill('12th');
    await expect(page.locator('.station-option:not([hidden])')).toHaveCount(1);
    const before = api.count();
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await api.settle(); // no clock advance: the switch polls immediately (well within one poll)
    expect(api.sent.length).toBe(before + 1);
    expect(api.sent[before]).toMatch(/\/api\/departures\/12TH$/);
    await expect(body(page)).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('#message')).toHaveText('No scheduled departures');
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expect(page.locator('.station-option[data-abbr="12TH"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('.station-option[data-abbr="EMBR"]')).not.toHaveAttribute('aria-current', /.*/);
    await expectSaved(page, s({ station: '12TH' }));
    // Polling continues for 12TH only, every 15 s.
    await advance(page, api, 15_000);
    expect(api.sent.slice(before).every((u) => u.endsWith('/api/departures/12TH'))).toBe(true);
    expect(api.sent.length).toBe(before + 2);
  });

  test('search ignores case and accents and matches abbreviation and city', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    const visible = () => page.locator('.station-option:not([hidden])');
    await page.locator('#settings-search').fill('MÓNTGÓMERY');
    await expect(visible()).toHaveCount(1);
    await expect(visible()).toHaveAttribute('data-abbr', 'MONT');
    await page.locator('#settings-search').fill('12th');
    await expect(visible()).toHaveCount(1);
    await page.locator('#settings-search').fill('walnut creek');
    await expect(visible().first()).toHaveAttribute('data-abbr', 'PHIL');
    await page.locator('#settings-search').fill('zzzzzz');
    await expect(visible()).toHaveCount(0);
    await expect(page.locator('#settings-stations-status')).toHaveText('No matching stations');
  });

  test('a late EMBR response after switching to 12TH is ignored (request aborted)', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/EMBR');
    const held = [];
    await page.route('**/api/departures/EMBR', (route) => { held.push(route); }); // never answered (yet)
    // Record each departures fetch's abort signal so the abort itself can be checked.
    await page.addInitScript(() => {
      window.__deps = [];
      const orig = window.fetch;
      window.fetch = function (url, opts) {
        if (String(url).includes('/api/departures/')) window.__deps.push({ url: String(url), signal: opts?.signal });
        return orig.apply(this, arguments);
      };
    });
    const t0 = new Date('2026-12-07T21:30:00-08:00').getTime();
    await page.clock.install({ time: t0 });
    await page.clock.pauseAt(t0 + 1000);
    await page.goto('/');
    await expect.poll(() => held.length).toBe(1);
    await expect(body(page)).toHaveAttribute('data-state', 'loading');
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    const aborted = () => page.evaluate(() => window.__deps.map((d) => `${d.url.split('/').pop()}:${d.signal?.aborted}`));
    await expect.poll(aborted, 'the EMBR fetch was aborted; only the 12TH one is live').toEqual(['EMBR:true', '12TH:false']);
    await api.settle();
    await expect(body(page)).toHaveAttribute('data-state', 'empty');
    // Release the old response anyway; the page must not show it.
    await held[0].fulfill({ json: payload(stressPlatforms(), { name: 'LATE EMBR', abbr: 'EMBR' }) }).catch(() => {});
    await page.waitForTimeout(300);
    await page.clock.runFor(1000);
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expect(body(page)).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('section.platform')).toHaveCount(0);
    expect(api.sent.filter((u) => u.endsWith('/EMBR')).length).toBe(1);
  });
});

// ---------- Station list failure ----------

test.describe('station list failure', () => {
  async function stubStations(page) {
    const ctl = { fail: true, requests: 0 };
    await page.route('**/api/stations', (route) => {
      ctl.requests++;
      return ctl.fail ? route.fulfill({ status: 503, json: { error: 'unavailable' } }) : route.fallback();
    });
    return ctl;
  }
  const status = (page) => page.locator('#settings-stations-status');
  const retry = (page) => page.locator('#settings-stations-retry');

  test('503 shows the retry message, then the list loads on the 10 s retry', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/stations');
    const ctl = await stubStations(page);
    await openWithClock(page, api);
    await longPress(page);
    await expect(sheet(page)).toHaveAttribute('open', '');
    await expect(status(page)).toHaveText('Can’t load the station list');
    await expect(status(page)).toBeVisible();
    await expect(retry(page)).toBeVisible();
    await expect(page.locator('.station-option')).toHaveCount(0);
    ctl.fail = false;
    await page.clock.runFor(9_000);
    expect(ctl.requests, 'no retry before 10 s').toBe(1);
    await page.clock.runFor(1_000);
    await expect(page.locator('.station-option')).toHaveCount(50);
    await expect(status(page)).toBeHidden();
    await expect(retry(page)).toBeHidden();
    expect(ctl.requests).toBe(2);
  });

  test('"Try again" button retries; timer retries stop when the sheet closes', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/stations');
    const ctl = await stubStations(page);
    await openWithClock(page, api);
    await longPress(page);
    await expect(status(page)).toHaveText('Can’t load the station list');
    // Still failing: the 10 s timer keeps retrying while open.
    await page.clock.runFor(10_000);
    await expect.poll(() => ctl.requests).toBe(2);
    await expect(status(page)).toHaveText('Can’t load the station list');
    // Close: no more retries.
    await page.locator('#settings-done').click();
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await advance(page, api, 35_000);
    expect(ctl.requests, 'no retries while closed').toBe(2);
    // Reopen (still failing), then tap the message once the server is back.
    await longPress(page);
    await expect.poll(() => ctl.requests).toBe(3);
    await expect(status(page)).toHaveText('Can’t load the station list');
    await expect(retry(page)).toHaveText('Try again');
    const box = await retry(page).boundingBox();
    expect(box.height, '"Try again" target height').toBeGreaterThanOrEqual(56);
    // Tapping while still failing retries once and shows the failure again.
    await retry(page).click();
    await expect.poll(() => ctl.requests).toBe(4);
    await expect(retry(page)).toBeVisible();
    ctl.fail = false;
    await retry(page).click();
    await expect(page.locator('.station-option')).toHaveCount(50);
    await expect(retry(page)).toBeHidden();
    expect(ctl.requests).toBe(5);
  });
});

// ---------- Filter and times ----------

test.describe('filter and times', () => {
  // Phase 6: exact-fit checks under a paused clock, measured without the advisory banner (its
  // refit runs on requestAnimationFrame, which the paused fake clock holds). Banner fit: extras.spec.js.
  test.beforeEach(async ({ page }) => { await routeAdvisories(page); });

  test('Platform 2 (mock EMBR) shows only platform 2', async ({ page, api }, info) => {
    await openWithClock(page, api);
    await expect(page.locator('section.platform')).toHaveCount(2);
    await openPanel(page);
    await expect(page.locator('.filter-option')).toHaveText(['All', 'North', 'South', 'Platform 1', 'Platform 2']);
    await page.locator('.filter-option[data-filter="platform-2"]').click();
    await expect(page.locator('.filter-option[data-filter="platform-2"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.filter-option[data-filter="all"]')).toHaveAttribute('aria-pressed', 'false');
    await expectSaved(page, s({ platform: 2 }));
    await page.locator('#settings-done').click();
    await expect(page.locator('section.platform')).toHaveCount(1);
    await expect(page.locator('section.platform')).toHaveAttribute('data-platform', '2');
    await expectNoOverflow(page);
    await expectFontFloor(page, info);
  });

  test('North (stress stub) shows only northbound platforms; choosing it clears a platform filter', async ({ page, api }, info) => {
    await stubAllStations(page);
    await openWithClock(page, api);
    await expect(page.locator('section.platform')).toHaveCount(4);
    await openPanel(page);
    await page.locator('.filter-option[data-filter="platform-3"]').click();
    await page.locator('.filter-option[data-filter="north"]').click();
    await expectSaved(page, s({ direction: 'North' }));
    await expect(page.locator('.filter-option[aria-pressed="true"]')).toHaveText(['North']);
    await page.locator('#settings-done').click();
    const plats = await page.locator('section.platform').evaluateAll((els) => els.map((e) => e.dataset.platform));
    expect(plats).toEqual(['2', '4']);
    for (const h of await page.locator('section.platform h2').allTextContents()) expect(h).toMatch(/North/);
    await expectNoOverflow(page);
    await expectFontFloor(page, info);
  });

  test('times 2: every row has at most 2 times, no overflow or truncation', async ({ page, api }, info) => {
    await stubAllStations(page);
    await openWithClock(page, api);
    expect(await page.locator('li.row').first().locator('.t').count()).toBe(3);
    await openPanel(page);
    await page.locator('.times-option[data-times="2"]').click();
    await expect(page.locator('.times-option[data-times="2"]')).toHaveAttribute('aria-pressed', 'true');
    await expectSaved(page, s({ timesPerRow: 2 }));
    await page.locator('#settings-done').click();
    const counts = await page.locator('li.row').evaluateAll((rows) => rows.map((r) => r.querySelectorAll('.t').length));
    expect(counts.length).toBeGreaterThan(0);
    expect(Math.max(...counts)).toBe(2);
    await expectNoOverflow(page);
    await expectFontFloor(page, info);
  });

  test('filter with no trains shows the hint, and the saved platform can still be cleared', async ({ page, api, consoleGuard }) => {
    await page.route(API, (route) => route.fulfill({
      json: payload([{ platform: 1, directions: ['South'], departures: [dep('Daly City', 'BLUE', 4)] }]),
    }));
    await openWithClock(page, api, '/?platform=2');
    await expect(body(page)).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('#message')).toHaveText('No scheduled departures · Platform 2 only');
    await openPanel(page);
    await expect(page.locator('.filter-option[data-filter="platform-2"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.filter-option[data-filter="north"]').click();
    await expect(page.locator('#message')).toHaveText('No scheduled departures · Northbound only');
    await expect(page.locator('.filter-option[data-filter="platform-2"]')).toHaveCount(0);
    await page.locator('.filter-option[data-filter="all"]').click();
    await expect(body(page)).toHaveAttribute('data-state', 'board');
  });
});

// ---------- Persistence ----------

test.describe('persistence', () => {
  test('reload keeps the station from localStorage', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expectSaved(page, s({ station: '12TH' }));
    const before = api.count();
    await page.reload();
    await api.settle();
    expect(api.sent[before], 'first request after reload').toMatch(/\/12TH$/);
    expect(api.sent.slice(before).every((u) => u.endsWith('/12TH'))).toBe(true);
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expect(body(page)).toHaveAttribute('data-state', 'empty');
    expect(await readLocal(page), 'loading does not rewrite the record').toEqual({ settings: s({ station: '12TH' }) });
  });

  test('empty localStorage starts on the defaults (EMBR, all platforms, 3 times, Auto by sun) and saves nothing', async ({ page, api }) => {
    await openWithClock(page, api);
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    await expect(body(page)).toHaveAttribute('data-state', 'board');
    expect(api.sent.every((u) => u.endsWith('/EMBR'))).toBe(true);
    await expect(page.locator('section.platform')).toHaveCount(2);
    expect(await page.locator('li.row').first().locator('.t').count()).toBe(3);
    await advance(page, api, 16_000);
    expect(await readLocal(page), 'nothing written without a tap').toBeNull();
    await openPanel(page);
    await expect(page.locator('.station-option[data-abbr="EMBR"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('.filter-option[data-filter="all"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.times-option[data-times="3"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.theme-option[data-mode="sun"]')).toHaveAttribute('aria-pressed', 'true');
    expect(await readLocal(page)).toBeNull();
  });

  test('cleared localStorage: a reload is back on EMBR defaults (nothing comes from the server)', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await expectSaved(page, s({ station: '12TH' }));
    await page.evaluate(() => localStorage.clear());
    const before = api.count();
    await page.reload();
    await api.settle();
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    expect(api.sent.slice(before).every((u) => u.endsWith('/EMBR'))).toBe(true);
    expect(await readLocal(page)).toBeNull();
  });

  for (const pending of [false, true]) {
    test(`old-format record {settings, savedAt, pending: ${pending}} loads, and is rewritten as {settings} only after a tap`, async ({ page, api }) => {
      const old = { settings: s({ station: '12TH', timesPerRow: 2 }), savedAt: '2026-12-05T00:00:00.000Z', pending };
      await seedLocal(page, old);
      await openWithClock(page, api);
      await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
      expect(api.sent.every((u) => u.endsWith('/12TH'))).toBe(true);
      await advance(page, api, 31_000); // two more polls: still untouched
      expect(await readLocal(page), 'not rewritten on load or by polls').toEqual(old);
      await openPanel(page);
      expect(await readLocal(page), 'not rewritten by opening the sheet').toEqual(old);
      await expect(page.locator('.times-option[data-times="2"]')).toHaveAttribute('aria-pressed', 'true');
      await page.locator('.filter-option[data-filter="south"]').click();
      await expectSaved(page, s({ station: '12TH', timesPerRow: 2, direction: 'South' }));
    });
  }

  test('old-format record without theme (pre-Phase 4) loads with the default theme; a tap writes {settings} with theme', async ({ page, api }) => {
    const old = { settings: { station: 'MONT', platform: null, direction: null, timesPerRow: 2 }, savedAt: '2026-12-01T00:00:00.000Z', pending: false };
    await seedLocal(page, old);
    await openWithClock(page, api);
    await expect(page.locator('#station-name')).toHaveText('Montgomery St.');
    expect(await readLocal(page)).toEqual(old);
    await openPanel(page);
    await expect(page.locator('.theme-option[data-mode="sun"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.times-option[data-times="3"]').click();
    await expectSaved(page, s({ station: 'MONT' }));
  });

  test('an invalid stored record is ignored: defaults, no errors', async ({ page, api }) => {
    await seedLocal(page, { settings: { station: 'EMBR', platform: 'x' }, savedAt: null, pending: true });
    await openWithClock(page, api);
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    await expect(body(page)).toHaveAttribute('data-state', 'board');
  });
});

// ---------- URL overrides ----------

test.describe('URL overrides', () => {
  const saved = { settings: s() };

  test('?station=MONT&times=2 overrides the saved EMBR without touching storage', async ({ page, api }) => {
    await stubAllStations(page);
    await seedLocal(page, saved);
    await openWithClock(page, api, '/?station=MONT&times=2');
    await expect(page.locator('#station-name')).toHaveText('Board MONT');
    expect(api.sent.every((u) => u.endsWith('/MONT'))).toBe(true);
    const counts = await page.locator('li.row').evaluateAll((rows) => rows.map((r) => r.querySelectorAll('.t').length));
    expect(Math.max(...counts)).toBe(2);
    await advance(page, api, 16_000);
    expect(await readLocal(page)).toEqual(saved);
  });

  test('a panel change drops the query string and saves what is shown plus the change', async ({ page, api }) => {
    await stubAllStations(page);
    await seedLocal(page, saved);
    await openWithClock(page, api, '/?station=MONT&times=2');
    await openPanel(page);
    await expect(page.locator('.times-option[data-times="2"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.filter-option[data-filter="south"]').click();
    expect(new URL(page.url()).search).toBe('');
    const want = s({ station: 'MONT', direction: 'South', timesPerRow: 2 });
    await expectSaved(page, want);
    await expect(page.locator('#station-name')).toHaveText('Board MONT');
  });

  test('a panel station change with ?station= drops the query string and saves the new station', async ({ page, api }) => {
    await seedLocal(page, saved);
    await openWithClock(page, api, '/?station=MONT&dir=north');
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    expect(new URL(page.url()).search).toBe('');
    await expectSaved(page, s({ station: '12TH' }));
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
  });
});

// ---------- Closing ----------

test.describe('closing the sheet', () => {
  test('auto-close: open at 59 s, a tap resets the timer, 60 s idle closes', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await advance(page, api, 59_000);
    await expect(sheet(page)).toHaveAttribute('open', '');
    await page.locator('#settings-title').click(); // a tap inside, on no control
    await advance(page, api, 59_000);
    await expect(sheet(page)).toHaveAttribute('open', '', { timeout: 1000 });
    await advance(page, api, 1_000);
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await expect(page.locator('button:visible, input:visible')).toHaveCount(0);
    // A fresh open with no input at all closes after exactly 60 s.
    await openPanel(page);
    await advance(page, api, 59_900);
    await expect(sheet(page)).toHaveAttribute('open', '');
    await advance(page, api, 100, 100);
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
  });

  test('typing in the search resets the auto-close timer', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await advance(page, api, 50_000);
    await page.locator('#settings-search').fill('mont');
    await advance(page, api, 50_000);
    await expect(sheet(page)).toHaveAttribute('open', '');
  });

  test('Escape closes', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await expect(body(page)).toHaveAttribute('data-state', 'board');
  });

  test('Done closes and the board has no visible controls again', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('#settings-done').click();
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await expect(page.locator('button:visible, input:visible, select:visible, a[href]:visible')).toHaveCount(0);
    await expectNoOverflow(page);
    // It opens again.
    await openPanel(page);
  });
});

// ---------- Code-review fixes ----------

test.describe('unknown stations are never saved', () => {
  test('?station=ZZZZ, tap Times 2: EMBR + times 2 saved, query gone, EMBR board', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    await openWithClock(page, api, '/?station=ZZZZ');
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
    await openPanel(page);
    await page.locator('.times-option[data-times="2"]').click();
    await api.settle();
    expect(new URL(page.url()).search).toBe('');
    await expectSaved(page, s({ timesPerRow: 2 }));
    await expect(body(page)).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    expect(JSON.stringify(await readLocal(page))).not.toContain('ZZZZ');
  });

  test('?station=ZZZZ with 12TH stored: tap Times 2 saves 12TH + times 2', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    await seedLocal(page, { settings: s({ station: '12TH' }) });
    await openWithClock(page, api, '/?station=ZZZZ');
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
    await openPanel(page);
    await page.locator('.times-option[data-times="2"]').click();
    expect(new URL(page.url()).search).toBe('');
    await expectSaved(page, s({ station: '12TH', timesPerRow: 2 }));
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
  });

  test('?station=ZZZZ with nothing tapped: nothing is saved, and a reload without the query is back on EMBR', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    await openWithClock(page, api, '/?station=ZZZZ');
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
    await advance(page, api, 16_000);
    expect(await readLocal(page)).toBeNull();
    await page.goto('/');
    await api.settle();
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    expect(await readLocal(page)).toBeNull();
  });

  test('?station=ZZZZ, choose 12TH in the panel: 12TH saved, never ZZZZ', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    await openWithClock(page, api, '/?station=ZZZZ');
    await openPanel(page);
    await expect(page.locator('.station-option[data-abbr="ZZZZ"]')).toHaveCount(0);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await expectSaved(page, s({ station: '12TH' }));
    expect(new URL(page.url()).search).toBe('');
  });
});

test.describe('long-press never gets stuck', () => {
  /** Remembers the last pointerdown's id so a synthetic pointercancel can target it. */
  async function recordPointerIds(page) {
    await page.addInitScript(() => {
      document.addEventListener('pointerdown', (e) => { if (e.isTrusted) window.__pid = e.pointerId; }, true);
    });
  }
  const center = (page) => ({ x: Math.round(page.viewportSize().width / 2), y: Math.round(page.viewportSize().height / 2) });

  test('a press ended by pointercancel does not open, and the next 1.5 s press does', async ({ page, api }) => {
    await recordPointerIds(page);
    await openWithClock(page, api);
    const { x, y } = center(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.evaluate(({ x, y }) => {
      document.getElementById('board').dispatchEvent(new PointerEvent('pointercancel', {
        pointerId: window.__pid, isPrimary: true, pointerType: 'mouse', clientX: x, clientY: y, bubbles: true,
      }));
    }, { x, y });
    await page.clock.runFor(2000);
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await page.mouse.up();
    await openPanel(page);
  });

  test('a second finger cancels the press; a missed pointerup for it does not block the next press', async ({ page, api }) => {
    await recordPointerIds(page);
    await openWithClock(page, api);
    const { x, y } = center(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    // Second finger down (non-primary); its pointerup is never delivered.
    await page.evaluate(({ x, y }) => {
      document.getElementById('board').dispatchEvent(new PointerEvent('pointerdown', {
        pointerId: 999, isPrimary: false, pointerType: 'touch', clientX: x + 100, clientY: y, bubbles: true,
      }));
    }, { x, y });
    await page.clock.runFor(2000);
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await page.mouse.up();
    await openPanel(page);
  });

  test('open, Done, long-press again: opens again', async ({ page, api }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('#settings-done').click();
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await openPanel(page);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await openPanel(page);
  });
});
