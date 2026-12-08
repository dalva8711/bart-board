// Phase 3 specs: hidden long-press settings sheet, station switch, filter/times, persistence,
// URL overrides, auto-close. WebKit at both iPad Air landscape sizes, mock server on 8181.
//
// Isolation: helpers.js routes /api/settings for every page to a per-test fake store
// (`settingsStore`). Only the "real server store" block at the bottom talks to the shared mock
// server's in-memory store; it runs in one project only and restores EMBR/defaults afterwards.
// No other spec can observe that store because every other spec's pages are stubbed.
import {
  test, expect, API, DEFAULTS, STORAGE_KEY, advance, openWithClock, attachConsoleGuard,
  dep, payload, stressPlatforms, expectNoOverflow, expectFontFloor,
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

/**
 * At least one PUT was sent and every PUT carried `want`. Exactly-one-PUT behaviour is pinned
 * down deterministically in the "save requests" tests.
 */
async function expectPutsOf(store, want) {
  await expect.poll(() => store.puts.length).toBeGreaterThan(0);
  expect(store.puts.every((b) => JSON.stringify(b) === JSON.stringify(want)), JSON.stringify(store.puts)).toBe(true);
}

// ---------- Long-press ----------

test.describe('long-press opens the sheet', () => {
  test('closed sheet adds no visible elements; 1.5 s hold opens it; the release taps nothing', async ({ page, api, settingsStore }) => {
    await openWithClock(page, api);
    await expect(body(page)).toHaveAttribute('data-state', 'board');
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await expect(page.locator('#settings')).toBeHidden();
    // Controls only exist after the first open.
    await expect(page.locator('#settings-search, .station-option, .filter-option, .times-option, #settings-done')).toHaveCount(0);
    await openPanel(page);
    await expect(page.locator('#settings-search')).toBeVisible();
    await expect(page.locator('#settings-done')).toBeVisible();
    expect(settingsStore.puts, 'the release of the opening press must not hit a control').toEqual([]);
    expect(settingsStore.gets, 'startup GET answered by the per-test fake store').toBe(1);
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
  test('search "12th", tap 12TH: the next request is for 12TH, name and empty state show, PUT sent', async ({ page, api, settingsStore }) => {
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
    await expectPutsOf(settingsStore, s({ station: '12TH' }));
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

test.describe('save requests', () => {
  test('one panel tap sends exactly one PUT even when the PUT is slower than the next poll', async ({ page, api, settingsStore }) => {
    let release;
    const gate = new Promise((r) => { release = r; });
    let putsSeen = 0;
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'PUT') {
        putsSeen++;
        await gate;
      }
      return route.fallback(); // to the per-test fake store
    });
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await api.settle(); // the 12TH poll completes while the PUT is held
    await advance(page, api, 10_000); // stay inside the 12 s PUT timeout
    const whileHeld = putsSeen;
    release();
    await expect.poll(() => settingsStore.puts.length).toBeGreaterThan(0);
    await page.waitForTimeout(300);
    expect(whileHeld, 'PUT requests sent for one tap while it was held').toBe(1);
    expect(settingsStore.puts).toEqual([s({ station: '12TH' })]);
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ station: '12TH' }), savedAt: settingsStore.savedAt, pending: false });
  });

  test('a PUT that fails with 503 is retried exactly once after the next good poll', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/settings');
    let putsSeen = 0;
    let failedPutDone;
    const failedPutHandled = new Promise((r) => { failedPutDone = r; });
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'PUT' && ++putsSeen === 1) {
        await route.fulfill({ status: 503, json: { error: 'unavailable' } });
        setTimeout(failedPutDone, 200); // let the page handle the 503 first
        return;
      }
      return route.fallback();
    });
    // The first 12TH poll answers only after the 503, so it is "the next good poll" for sure.
    await page.route('**/api/departures/12TH', async (route) => {
      await failedPutHandled;
      return route.fallback();
    });
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await failedPutHandled;
    expect(putsSeen, 'no retry before the next good poll').toBe(1);
    expect((await readLocal(page)).pending, 'still pending after the 503').toBe(true);
    await api.settle(); // the held 12TH poll completes: exactly one retry
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ station: '12TH' }), savedAt: settingsStore.savedAt, pending: false });
    await advance(page, api, 30_000); // two more good polls: nothing more to send
    expect(putsSeen, 'one failed PUT + exactly one retry').toBe(2);
    expect(settingsStore.puts).toEqual([s({ station: '12TH' })]);
    await expect(body(page)).toHaveAttribute('data-state', 'empty');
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
  test('Platform 2 (mock EMBR) shows only platform 2', async ({ page, api, settingsStore }, info) => {
    await openWithClock(page, api);
    await expect(page.locator('section.platform')).toHaveCount(2);
    await openPanel(page);
    await expect(page.locator('.filter-option')).toHaveText(['All', 'North', 'South', 'Platform 1', 'Platform 2']);
    await page.locator('.filter-option[data-filter="platform-2"]').click();
    await expect(page.locator('.filter-option[data-filter="platform-2"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.filter-option[data-filter="all"]')).toHaveAttribute('aria-pressed', 'false');
    expect(settingsStore.puts.at(-1)).toEqual(s({ platform: 2 }));
    await page.locator('#settings-done').click();
    await expect(page.locator('section.platform')).toHaveCount(1);
    await expect(page.locator('section.platform')).toHaveAttribute('data-platform', '2');
    await expectNoOverflow(page);
    await expectFontFloor(page, info);
  });

  test('North (stress stub) shows only northbound platforms; choosing it clears a platform filter', async ({ page, api, settingsStore }, info) => {
    await stubAllStations(page);
    await openWithClock(page, api);
    await expect(page.locator('section.platform')).toHaveCount(4);
    await openPanel(page);
    await page.locator('.filter-option[data-filter="platform-3"]').click();
    await page.locator('.filter-option[data-filter="north"]').click();
    expect(settingsStore.puts.at(-1)).toEqual(s({ direction: 'North' }));
    await expect(page.locator('.filter-option[aria-pressed="true"]')).toHaveText(['North']);
    await page.locator('#settings-done').click();
    const plats = await page.locator('section.platform').evaluateAll((els) => els.map((e) => e.dataset.platform));
    expect(plats).toEqual(['2', '4']);
    for (const h of await page.locator('section.platform h2').allTextContents()) expect(h).toMatch(/North/);
    await expectNoOverflow(page);
    await expectFontFloor(page, info);
  });

  test('times 2: every row has at most 2 times, no overflow or truncation', async ({ page, api, settingsStore }, info) => {
    await stubAllStations(page);
    await openWithClock(page, api);
    expect(await page.locator('li.row').first().locator('.t').count()).toBe(3);
    await openPanel(page);
    await page.locator('.times-option[data-times="2"]').click();
    await expect(page.locator('.times-option[data-times="2"]')).toHaveAttribute('aria-pressed', 'true');
    expect(settingsStore.puts.at(-1)).toEqual(s({ timesPerRow: 2 }));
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
  test('reload keeps the station from localStorage (server copy wiped)', async ({ page, api, settingsStore }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expect.poll(async () => (await readLocal(page))?.pending).toBe(false);
    settingsStore.seed(null); // prove the reload uses localStorage, not the server
    const before = api.count();
    await page.reload();
    await api.settle();
    expect(api.sent[before], 'first request after reload').toMatch(/\/12TH$/);
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expect(body(page)).toHaveAttribute('data-state', 'empty');
  });

  test('cleared localStorage: the server copy is adopted', async ({ page, api, settingsStore }) => {
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await expect.poll(() => settingsStore.writes).toBe(1);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await api.settle();
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ station: '12TH' }), savedAt: settingsStore.savedAt, pending: false });
  });

  test('empty localStorage adopts the (stubbed) server copy without a PUT', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/EMBR'); // the default's first request may be aborted by the switch
    settingsStore.seed(s({ station: 'MONT', timesPerRow: 2 }), '2026-12-05T10:00:00.000Z');
    await openWithClock(page, api);
    await expect(page.locator('#station-name')).toHaveText('Montgomery St.');
    await api.settle();
    expect(api.sent.at(-1)).toMatch(/\/MONT$/);
    expect(await readLocal(page)).toEqual({ settings: s({ station: 'MONT', timesPerRow: 2 }), savedAt: '2026-12-05T10:00:00.000Z', pending: false });
    expect(settingsStore.puts).toEqual([]);
  });

  test('pending local change wins over the server copy and is PUT', async ({ page, api, settingsStore }) => {
    await seedLocal(page, { settings: s({ station: '12TH' }), savedAt: '2026-12-01T00:00:00.000Z', pending: true });
    settingsStore.seed(s({ station: 'MONT' }), '2026-12-06T00:00:00.000Z'); // newer, but local is pending
    await openWithClock(page, api);
    await expect.poll(() => settingsStore.puts).toEqual([s({ station: '12TH' })]);
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    expect(api.sent.every((u) => u.endsWith('/12TH'))).toBe(true);
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ station: '12TH' }), savedAt: settingsStore.savedAt, pending: false });
  });

  test('server copy newer than local (not pending) is adopted', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/12TH');
    await seedLocal(page, { settings: s({ station: '12TH' }), savedAt: '2026-12-01T00:00:00.000Z', pending: false });
    settingsStore.seed(s({ station: 'MONT' }), '2026-12-06T00:00:00.000Z');
    await openWithClock(page, api);
    expect(api.sent[0]).toMatch(/\/12TH$/); // rendered from local first
    await expect(page.locator('#station-name')).toHaveText('Montgomery St.');
    expect(settingsStore.puts).toEqual([]);
    expect((await readLocal(page)).settings.station).toBe('MONT');
  });

  test('server copy older than local is not adopted', async ({ page, api, settingsStore }) => {
    await seedLocal(page, { settings: s({ station: '12TH' }), savedAt: '2026-12-06T00:00:00.000Z', pending: false });
    settingsStore.seed(s({ station: 'MONT' }), '2026-12-01T00:00:00.000Z');
    await openWithClock(page, api);
    await expect.poll(() => settingsStore.gets).toBe(1);
    await api.settle();
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    expect(api.sent.every((u) => u.endsWith('/12TH'))).toBe(true);
    expect(settingsStore.puts).toEqual([]);
  });
});

// ---------- URL overrides ----------

test.describe('URL overrides', () => {
  const saved = { settings: s(), savedAt: '2026-12-05T00:00:00.000Z', pending: false };

  test('?station=MONT&times=2 overrides the saved EMBR without touching storage', async ({ page, api, settingsStore }) => {
    await stubAllStations(page);
    await seedLocal(page, saved);
    settingsStore.seed(saved.settings, saved.savedAt);
    await openWithClock(page, api, '/?station=MONT&times=2');
    await expect(page.locator('#station-name')).toHaveText('Board MONT');
    expect(api.sent.every((u) => u.endsWith('/MONT'))).toBe(true);
    const counts = await page.locator('li.row').evaluateAll((rows) => rows.map((r) => r.querySelectorAll('.t').length));
    expect(Math.max(...counts)).toBe(2);
    await advance(page, api, 16_000);
    expect(await readLocal(page)).toEqual(saved);
    expect(settingsStore.puts).toEqual([]);
  });

  test('a panel change drops the query string and saves what is shown plus the change', async ({ page, api, settingsStore }) => {
    await stubAllStations(page);
    await seedLocal(page, saved);
    settingsStore.seed(saved.settings, saved.savedAt);
    await openWithClock(page, api, '/?station=MONT&times=2');
    await openPanel(page);
    await expect(page.locator('.times-option[data-times="2"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.filter-option[data-filter="south"]').click();
    expect(new URL(page.url()).search).toBe('');
    const want = s({ station: 'MONT', direction: 'South', timesPerRow: 2 });
    await expectPutsOf(settingsStore, want);
    await expect.poll(async () => (await readLocal(page))?.settings).toEqual(want);
    await expect(page.locator('#station-name')).toHaveText('Board MONT');
  });

  test('a panel station change with ?station= drops the query string and saves the new station', async ({ page, api, settingsStore }) => {
    await seedLocal(page, saved);
    settingsStore.seed(saved.settings, saved.savedAt);
    await openWithClock(page, api, '/?station=MONT&dir=north');
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    expect(new URL(page.url()).search).toBe('');
    await expectPutsOf(settingsStore, s({ station: '12TH' }));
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

/** Counts PUTs to /api/settings in flight (request seen until it finishes or fails), and the max. */
function trackPuts(page) {
  const t = { started: 0, finished: 0, inFlight: 0, max: 0 };
  const isPut = (r) => r.url().endsWith('/api/settings') && r.method() === 'PUT';
  page.on('request', (r) => { if (!isPut(r)) return; t.started++; t.inFlight++; t.max = Math.max(t.max, t.inFlight); });
  const done = (r) => { if (!isPut(r)) return; t.finished++; t.inFlight--; };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return t;
}

test.describe('unknown or rejected stations are never saved', () => {
  test('?station=ZZZZ, tap Times 2: EMBR + times 2 saved, query gone, EMBR board', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    await openWithClock(page, api, '/?station=ZZZZ');
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
    await openPanel(page);
    await page.locator('.times-option[data-times="2"]').click();
    await api.settle();
    expect(new URL(page.url()).search).toBe('');
    await expectPutsOf(settingsStore, s({ timesPerRow: 2 }));
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ timesPerRow: 2 }), savedAt: settingsStore.savedAt, pending: false });
    await expect(body(page)).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    expect(JSON.stringify(settingsStore.puts)).not.toContain('ZZZZ');
  });

  test('?station=ZZZZ with 12TH stored: tap Times 2 saves 12TH + times 2', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    const stored = { settings: s({ station: '12TH' }), savedAt: '2026-12-05T00:00:00.000Z', pending: false };
    await seedLocal(page, stored);
    settingsStore.seed(stored.settings, stored.savedAt);
    await openWithClock(page, api, '/?station=ZZZZ');
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
    await openPanel(page);
    await page.locator('.times-option[data-times="2"]').click();
    expect(new URL(page.url()).search).toBe('');
    await expectPutsOf(settingsStore, s({ station: '12TH', timesPerRow: 2 }));
    await expect.poll(async () => (await readLocal(page))?.settings).toEqual(s({ station: '12TH', timesPerRow: 2 }));
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
  });

  test('a 400 for a 12TH PUT puts the board and storage back on the last accepted copy', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/settings');
    consoleGuard.allowLoadFailure('/api/departures/12TH'); // may be aborted by the switch back
    const accepted = { settings: s({ timesPerRow: 2 }), savedAt: '2026-12-05T00:00:00.000Z', pending: false };
    await seedLocal(page, accepted);
    settingsStore.seed(accepted.settings, accepted.savedAt);
    await page.route('**/api/settings', (route) => {
      const r = route.request();
      if (r.method() === 'PUT' && r.postDataJSON()?.station === '12TH') {
        return route.fulfill({ status: 400, json: { error: 'invalid_settings' } });
      }
      return route.fallback();
    });
    await openWithClock(page, api);
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    await openPanel(page);
    await page.locator('.station-option[data-abbr="12TH"]').click();
    await api.settle();
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    await expect(body(page)).toHaveAttribute('data-state', 'board');
    await expect.poll(() => readLocal(page)).toEqual(accepted);
    await expect(page.locator('.station-option[data-abbr="EMBR"]')).toHaveAttribute('aria-current', 'true');
    expect(settingsStore.writes, 'the fake store accepted nothing').toBe(0);
    expect(api.sent.at(-1)).toMatch(/\/EMBR$/);
    // A reload doesn't bring 12TH back.
    await page.reload();
    await api.settle();
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
  });
});

test.describe('one PUT at a time', () => {
  test('3 quick taps while the first PUT is held: max 1 in flight, 2 PUTs, latest settings win', async ({ page, api, settingsStore }) => {
    const puts = trackPuts(page);
    let release;
    const gate = new Promise((r) => { release = r; });
    let first = true;
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'PUT' && first) {
        first = false;
        await gate;
      }
      return route.fallback();
    });
    await openWithClock(page, api);
    await openPanel(page);
    await page.locator('.filter-option[data-filter="platform-1"]').click();
    await page.locator('.filter-option[data-filter="all"]').click();
    await page.locator('.times-option[data-times="2"]').click();
    await page.waitForTimeout(300);
    expect(puts.started, 'only the first PUT is out while it is held').toBe(1);
    release();
    await expect.poll(() => puts.finished).toBe(2);
    await page.waitForTimeout(300);
    expect(puts.max, 'PUTs in flight at once').toBe(1);
    expect(puts.started).toBe(2);
    expect(settingsStore.puts).toEqual([s({ platform: 1 }), s({ timesPerRow: 2 })]);
    expect(settingsStore.settings).toEqual(s({ timesPerRow: 2 }));
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ timesPerRow: 2 }), savedAt: settingsStore.savedAt, pending: false });
    await page.locator('#settings-done').click();
    await expect(page.locator('section.platform')).toHaveCount(2);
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

test.describe('save retry without good departures', () => {
  test('departures 502 + PUT 503 once: the next (502) poll sends exactly 1 retry, which succeeds', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    consoleGuard.allowLoadFailure('/api/settings');
    await page.route(API, (route) => route.fulfill({ status: 502, json: { error: 'upstream_unavailable' } }));
    let putsSeen = 0;
    await page.route('**/api/settings', (route) => {
      if (route.request().method() === 'PUT' && ++putsSeen === 1) return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      return route.fallback();
    });
    await openWithClock(page, api);
    await expect(body(page)).toHaveAttribute('data-state', 'waiting');
    await expect(page.locator('#message')).toHaveText('Waiting for BART…');
    await openPanel(page);
    await page.locator('.times-option[data-times="2"]').click();
    await expect.poll(() => putsSeen).toBe(1);
    await page.waitForTimeout(300);
    expect((await readLocal(page)).pending).toBe(true);
    // Step the clock until the next departures poll goes out (it answers 502: our server is up).
    const polls = api.count();
    let steps = 0;
    while (api.count() === polls && steps++ < 16) {
      expect(putsSeen, 'no retry before the next poll').toBe(1);
      await page.clock.runFor(1000);
      await api.settle();
    }
    expect(api.count(), 'exactly one new poll').toBe(polls + 1);
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ timesPerRow: 2 }), savedAt: settingsStore.savedAt, pending: false });
    await advance(page, api, 30_000);
    expect(putsSeen, 'one failed PUT + exactly one retry').toBe(2);
    await expect(body(page)).toHaveAttribute('data-state', 'waiting');
  });

  test('unknown state (polling stopped): a failed PUT is retried by the 60 s timer', async ({ page, api, settingsStore, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/12TH');
    consoleGuard.allowLoadFailure('/api/settings');
    // Pending local change for a station the departures API calls unknown: polling stops for good.
    await seedLocal(page, { settings: s({ station: '12TH' }), savedAt: null, pending: true });
    await page.route('**/api/departures/12TH', (route) => route.fulfill({ status: 404, json: { error: 'unknown_station' } }));
    let depDone;
    const depFinished = new Promise((r) => { depDone = r; });
    page.on('requestfinished', (r) => { if (r.url().includes('/api/departures/12TH')) depDone(); });
    let putsSeen = 0;
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'PUT' && ++putsSeen === 1) {
        await depFinished; // fail only after the (only) poll is over, so no poll can retry it
        await new Promise((r) => setTimeout(r, 100));
        return route.fulfill({ status: 503, json: { error: 'unavailable' } });
      }
      return route.fallback();
    });
    await openWithClock(page, api);
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
    await expect.poll(() => putsSeen).toBe(1);
    await page.waitForTimeout(300);
    expect((await readLocal(page)).pending).toBe(true);
    await advance(page, api, 30_000, 5000);
    expect(putsSeen, 'nothing retries before the timer').toBe(1);
    await advance(page, api, 31_000, 1000); // past the 60 s retry timer
    await expect.poll(() => putsSeen).toBe(2);
    await expect.poll(() => readLocal(page)).toEqual({ settings: s({ station: '12TH' }), savedAt: settingsStore.savedAt, pending: false });
    await advance(page, api, 60_000, 5000);
    expect(putsSeen, 'nothing left to retry').toBe(2);
    expect(api.count(), 'polling stayed stopped').toBe(1);
    await expect(body(page)).toHaveAttribute('data-state', 'unknown');
  });
});

// ---------- Real server store (the ONLY spec that uses it) ----------

test.describe('real server store', () => {
  test.use({ realSettings: true });

  test('PUT via the panel, then a new context with empty storage loads that station', async ({ page, api, request, browser }, info) => {
    // The mock server's store is shared by every worker: run in one project only, never in parallel.
    test.skip(info.project.name !== 'ipad-air-11', 'uses the shared server store; runs in one project only');
    let other;
    try {
      const start = await (await request.get('/api/settings')).json();
      expect([null, 'EMBR']).toContain(start.settings?.station ?? null);

      await openWithClock(page, api);
      await openPanel(page);
      const put = page.waitForResponse((r) => r.url().endsWith('/api/settings') && r.request().method() === 'PUT');
      await page.locator('.station-option[data-abbr="12TH"]').click();
      const res = await put;
      expect(res.status()).toBe(200);
      const saved = await res.json();
      expect(saved.settings).toEqual(s({ station: '12TH' }));
      expect(Date.parse(saved.savedAt)).not.toBeNaN();

      // Wait for the page's final synced copy (there may be a second PUT, see "save requests").
      await expect.poll(async () => (await readLocal(page))?.pending).toBe(false);
      const final = await readLocal(page);
      const got = await (await request.get('/api/settings')).json();
      expect(got).toEqual({ settings: s({ station: '12TH' }), savedAt: final.savedAt });

      other = await browser.newContext({ baseURL: info.project.use.baseURL, viewport: page.viewportSize() });
      const p2 = await other.newPage();
      const guard = attachConsoleGuard(p2);
      guard.allowLoadFailure('/api/departures/EMBR'); // the default's request may be aborted by the adopt
      await p2.goto('/');
      await expect(p2.locator('#station-name')).toHaveText('12th St./Oakland City Center');
      await expect(p2.locator('body')).toHaveAttribute('data-state', 'empty');
      const local = await p2.evaluate((k) => JSON.parse(localStorage.getItem(k)), STORAGE_KEY);
      expect(local).toEqual({ settings: s({ station: '12TH' }), savedAt: got.savedAt, pending: false });
      expect(guard.errors).toEqual([]);
    } finally {
      await other?.close();
      const restore = await request.put('/api/settings', { data: DEFAULTS });
      expect(restore.status(), 'restore the server store to EMBR/defaults').toBe(200);
      expect((await restore.json()).settings).toEqual(DEFAULTS);
    }
  });
});
