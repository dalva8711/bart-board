// Phase 2 board specs. Runs in WebKit at both iPad Air landscape sizes (see playwright.config.js)
// against the mock server on 8181. Any stub data lives only in this file; the app never invents data.
import { test as base, expect } from '@playwright/test';

const API = '**/api/departures/*';
const POLL_MS = 15_000;

// ---------- Fixtures: console errors + request tracking ----------

/**
 * Every spec collects console errors and page errors and fails on any of them.
 * A spec may allow the browser's own "Failed to load resource" line, and only for the
 * URL it blocks or expects a 404 from, by calling allowLoadFailure(substring).
 */
const test = base.extend({
  consoleGuard: [
    async ({ page }, use) => {
      const errors = [];
      const allowed = [];
      page.on('console', (msg) => {
        if (msg.type() !== 'error' && msg.type() !== 'warning') return;
        const text = msg.text();
        const url = msg.location()?.url ?? '';
        const isLoadFailure = /^Failed to load resource/.test(text);
        if (isLoadFailure && allowed.some((s) => url.includes(s) || text.includes(s))) return;
        errors.push(`[${msg.type()}] ${text} ${url}`);
      });
      page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));
      await use({ allowLoadFailure: (s) => allowed.push(s) });
      expect(errors, 'console errors/warnings').toEqual([]);
    },
    { auto: true },
  ],
  api: async ({ page }, use) => {
    const sent = [];
    const pending = new Set();
    const isApi = (r) => r.url().includes('/api/departures/');
    page.on('request', (r) => {
      if (!isApi(r)) return;
      sent.push(r.url());
      pending.add(r);
    });
    page.on('requestfinished', (r) => pending.delete(r));
    page.on('requestfailed', (r) => pending.delete(r));
    await use({
      sent,
      count: () => sent.length,
      /** Waits (real time) until no /api/departures request is in flight. */
      async settle() {
        const end = Date.now() + 5000;
        while (pending.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
        await new Promise((r) => setTimeout(r, 30)); // let the page handle the response
      },
    });
  },
});

/**
 * Advances the fake clock in 1 s steps, letting in-flight requests finish between steps,
 * so the 12 s fetch timeout never fires just because the clock jumped.
 */
async function advance(page, api, ms, step = 1000) {
  for (let done = 0; done < ms; done += step) {
    await page.clock.runFor(Math.min(step, ms - done));
    await api.settle();
  }
}

/** Installs a paused fake clock, then loads the page and waits for the first response. */
async function openWithClock(page, api, url = '/') {
  const t0 = new Date('2026-12-07T21:30:00-08:00').getTime();
  await page.clock.install({ time: t0 });
  await page.clock.pauseAt(t0 + 1000);
  await page.goto(url);
  await api.settle();
}

// ---------- Stub data (test-only) ----------

const COLORS = {
  RED: '#ff0000', YELLOW: '#ffff33', BLUE: '#0099cc', GREEN: '#339933',
  ORANGE: '#ff9933', BEIGE: '#d5cfa3',
};

function dep(destination, line, minutes, cars = 8) {
  const leaving = minutes === 'Leaving';
  return {
    destination, destinationAbbr: destination.slice(0, 4).toUpperCase(),
    minutes: leaving ? 0 : minutes, leaving, cars, line, color: COLORS[line] ?? null,
    bikes: true, delayMinutes: 0, delayed: false, cancelled: false, limited: false,
  };
}

function payload(platforms, { stale = false, ageSec = 5, name = 'San Francisco International Airport (SFO)' } = {}) {
  const now = Date.now();
  return {
    station: { abbr: 'SFIA', name },
    updatedAt: new Date(now - ageSec * 1000).toISOString(),
    serverTime: new Date(now).toISOString(),
    stale,
    platforms,
  };
}

/**
 * 4 platforms, 16 rows, 14 distinct destinations, includes the longest name the plan sizes for
 * ("Berryessa/North San Jose") and a Leaving train.
 */
function stressPlatforms() {
  const row = (d, line, times) => times.map((m, i) => dep(d, line, m, [10, 8, 6][i % 3]));
  return [
    { platform: 1, directions: ['South'], departures: [
      ...row('Daly City', 'BLUE', [2, 17, 32]),
      ...row('SFO/Millbrae', 'YELLOW', [5, 20, 35]),
      ...row('Millbrae', 'RED', [9, 24, 39]),
      ...row('SF Airport', 'YELLOW', [12, 27, 42]),
    ] },
    { platform: 2, directions: ['North'], departures: [
      ...row('Richmond', 'RED', [3, 18, 33]),
      ...row('Antioch', 'YELLOW', [6, 21, 36]),
      ...row('Pittsburg/Bay Point', 'YELLOW', [11, 26, 41]),
      ...row('Dublin/Pleasanton', 'BLUE', [14, 29, 44]),
    ] },
    { platform: 3, directions: ['South'], departures: [
      ...row('Berryessa/North San Jose', 'GREEN', ['Leaving', 15, 30]),
      ...row('Warm Springs', 'ORANGE', [4, 19, 34]),
      ...row('Fremont', 'ORANGE', [8, 23, 38]),
      ...row('Dublin/Pleasanton', 'BLUE', [13, 28, 43]),
    ] },
    { platform: 4, directions: ['North'], departures: [
      ...row('Richmond', 'ORANGE', [1, 16, 31]),
      ...row('Daly City', 'GREEN', [7, 22, 37]),
      ...row('OAK Airport', 'BEIGE', [10, 25, 40]),
      ...row('MacArthur', 'RED', [15, 30, 45]),
    ] },
  ];
}

/** Much denser: 4 platforms x 9 rows, so fit-to-screen must trim at both sizes. */
function overloadPlatforms() {
  const names = [
    'Berryessa/North San Jose', 'Warm Springs', 'Pittsburg/Bay Point', 'Dublin/Pleasanton',
    'OAK Airport', 'SF Airport', 'Richmond', 'Antioch', 'Daly City',
  ];
  const lines = Object.keys(COLORS);
  return [1, 2, 3, 4].map((platform) => ({
    platform,
    directions: [platform % 2 ? 'South' : 'North'],
    departures: names.flatMap((d, i) => {
      const first = i === 0 && platform === 3 ? 'Leaving' : i * 4 + platform;
      return [dep(d, lines[i % lines.length], first), dep(d, lines[i % lines.length], i * 4 + platform + 15)];
    }),
  }));
}

// ---------- Layout assertions ----------

/**
 * Nothing scrolls, nothing is clipped (revised fit-to-screen rules):
 * - page never scrolls; station name and header fit;
 * - no .dest/.t/.cars is clipped (scrollWidth) or sticks out of its platform column or #board;
 * - no row reaches into the column gap (every row stays inside its section);
 * - every destination is at most 2 lines (height <= 2.3 x line-height) and only breaks
 *   at "/" or a space, never mid-word.
 */
async function expectNoOverflow(page) {
  const r = await page.evaluate(() => {
    const se = document.scrollingElement;
    const boardEl = document.getElementById('board');
    const board = boardEl.getBoundingClientRect();
    const name = document.getElementById('station-name');
    const header = document.getElementById('header').getBoundingClientRect();
    const tol = 0.5;
    const inside = (b, box) => b.left >= box.left - tol && b.right <= box.right + tol &&
      b.top >= box.top - tol && b.bottom <= box.bottom + tol;
    const label = (e) => `${e.className || e.tagName}: ${e.textContent}`;
    const truncated = [...boardEl.querySelectorAll('.dest, .t, .cars, h2')]
      .filter((e) => e.scrollWidth > e.clientWidth + tol)
      .map(label);
    const outsideBoard = [];
    const outsideColumn = [];
    for (const section of boardEl.querySelectorAll('section.platform')) {
      const col = section.getBoundingClientRect();
      if (!inside(col, board)) outsideBoard.push(`section ${section.dataset.platform}`);
      for (const e of section.querySelectorAll('.row, .row > *, h2')) {
        const b = e.getBoundingClientRect();
        if (!inside(b, board)) outsideBoard.push(label(e));
        if (b.left < col.left - tol || b.right > col.right + tol) outsideColumn.push(`P${section.dataset.platform} ${label(e)}`);
      }
    }
    const tooManyLines = [];
    const midWordBreaks = [];
    for (const d of boardEl.querySelectorAll('.dest')) {
      const lh = parseFloat(getComputedStyle(d).lineHeight);
      if (d.getBoundingClientRect().height > 2.3 * lh) tooManyLines.push(d.textContent);
      // Find where lines break: the char before each new line must be "/" or " ".
      const text = d.textContent;
      const range = document.createRange();
      let prevTop = null;
      let i = 0;
      for (const node of d.childNodes) {
        if (node.nodeType !== Node.TEXT_NODE) continue;
        for (let k = 0; k < node.length; k++, i++) {
          range.setStart(node, k);
          range.setEnd(node, k + 1);
          const rect = range.getClientRects()[0];
          if (!rect || text[i] === ' ') continue;
          if (prevTop !== null && rect.top > prevTop + lh / 2) {
            const before = text.slice(0, i).trimEnd().slice(-1);
            if (before !== '/' && text[i - 1] !== ' ') midWordBreaks.push(`${text} @${i}`);
          }
          prevTop = rect.top;
        }
      }
    }
    return {
      scrollH: se.scrollHeight, scrollW: se.scrollWidth, innerH: innerHeight, innerW: innerWidth,
      nameClipped: name.scrollWidth > name.clientWidth + tol,
      headerOut: header.right > innerWidth + tol,
      truncated, outsideBoard, outsideColumn, tooManyLines, midWordBreaks,
    };
  });
  expect(r.scrollH, 'page scrollHeight').toBeLessThanOrEqual(r.innerH);
  expect(r.scrollW, 'page scrollWidth').toBeLessThanOrEqual(r.innerW);
  expect(r.nameClipped, 'station name clipped').toBe(false);
  expect(r.headerOut, 'header wider than viewport').toBe(false);
  expect(r.truncated, 'clipped text').toEqual([]);
  expect(r.outsideBoard, 'elements outside #board').toEqual([]);
  expect(r.outsideColumn, 'elements outside their platform column (column gap)').toEqual([]);
  expect(r.tooManyLines, 'destinations over 2 lines').toEqual([]);
  expect(r.midWordBreaks, 'destinations broken mid-word').toEqual([]);
}

/** Computed font sizes (px) of the board text, smallest first. */
async function boardFonts(page) {
  return page.evaluate(() => {
    const px = (sel) => [...document.querySelectorAll(`#board ${sel}`)].map((e) => parseFloat(getComputedStyle(e).fontSize));
    const all = [...document.querySelectorAll('#board *')]
      .filter((e) => e.childElementCount === 0 && e.textContent.trim())
      .map((e) => parseFloat(getComputedStyle(e).fontSize));
    // .dest may contain <wbr>, so measure it directly.
    return { min: Math.min(...all, ...px('.dest')), dest: Math.min(...px('.dest')), h2: Math.min(...px('h2')), cars: Math.min(...px('.cars')) };
  });
}

/** Font floor from the revised plan: destinations >= 23 px, nothing under 16 px. */
async function expectFontFloor(page, info) {
  const f = await boardFonts(page);
  info.annotations.push({ type: 'board fonts (px)', description: JSON.stringify(f) });
  expect(f.dest, 'smallest destination font').toBeGreaterThanOrEqual(23);
  expect(f.min, 'smallest board font').toBeGreaterThanOrEqual(16);
}

// ---------- Specs ----------

test.describe('board (mock EMBR)', () => {
  test('renders Embarcadero with 2 platforms and 5 rows, no overflow, fills the board', async ({ page }, info) => {
    await page.goto('/');
    await expect(page).toHaveTitle('BART Board');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    await expect(page.locator('section.platform')).toHaveCount(2);
    await expect(page.locator('li.row')).toHaveCount(5);
    await expect(page.locator('#board')).toHaveAttribute('data-layout', 'stack');
    await expect(page.locator('#board')).toHaveAttribute('data-trimmed', '0');
    await expect(page.locator('section.platform h2').first()).toHaveText(/^Platform 1 · South$/i);
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'fresh');
    await expect(page.locator('#status')).toHaveText(/^Updated \d+ s ago$/);
    await expect(page.locator('#clock')).toHaveText(/^\d{1,2}:\d{2} [AP]M$/);
    await expect(page.locator('#rotate')).toBeHidden();
    // Times come straight from the payload ("N min"), first row of platform 1 is Daly City at 6 min.
    const first = page.locator('section.platform[data-platform="1"] li.row').first();
    await expect(first.locator('.dest')).toHaveText('Daly City');
    await expect(first.locator('.t1')).toHaveText('6 min');
    await expect(first.locator('.cars')).toHaveText('6 car');
    await expectNoOverflow(page);
    await expectFontFloor(page, info);
    // Quiet station: type scales up and fills the board (no big empty band at the bottom).
    const fill = await page.evaluate(() => {
      const b = document.getElementById('board');
      const top = b.getBoundingClientRect().top;
      const rows = [...b.querySelectorAll('li.row')];
      return (rows.at(-1).getBoundingClientRect().bottom - top) / b.clientHeight;
    });
    info.annotations.push({ type: 'EMBR fill of #board height', description: fill.toFixed(3) });
    expect(fill).toBeGreaterThanOrEqual(0.8);
  });

  test('no visible controls on the board', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('button, input, select, textarea, a[href]')).toHaveCount(0);
  });
});

test.describe('stress layout (stubbed)', () => {
  test('4 platforms / 16 rows incl. Berryessa/North San Jose and Leaving: 2 columns, no overflow', async ({ page }, info) => {
    await page.route(API, (route) => route.fulfill({ json: payload(stressPlatforms()) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#board')).toHaveAttribute('data-layout', 'columns');
    await expect(page.locator('section.platform')).toHaveCount(4);
    await expect(page.locator('.dest', { hasText: 'Berryessa/North San Jose' })).toBeVisible();
    await expect(page.locator('.t1', { hasText: 'Leaving' })).toBeVisible();
    await expect(page.locator('#station-name')).toHaveText('San Francisco International Airport (SFO)');
    await expectNoOverflow(page);
    // Two columns really are side by side.
    const xs = await page.locator('section.platform').evaluateAll((s) => s.map((e) => Math.round(e.getBoundingClientRect().left)));
    expect(new Set(xs).size).toBe(2);
    await expect(page.locator('#board')).toHaveAttribute('data-trimmed', '0');
    await expectFontFloor(page, info);
  });

  test('overloaded board trims rows, keeps soonest trains and every platform', async ({ page }, info) => {
    await page.route(API, (route) => route.fulfill({ json: payload(overloadPlatforms()) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#board')).toHaveAttribute('data-layout', 'columns');
    const trimmed = Number(await page.locator('#board').getAttribute('data-trimmed'));
    expect(trimmed).toBeGreaterThan(0);
    expect(await page.locator('li.row').count()).toBe(36 - trimmed);
    await expect(page.locator('section.platform')).toHaveCount(4);
    for (const p of [1, 2, 3, 4]) {
      await expect(page.locator(`section.platform[data-platform="${p}"] li.row`).first()).toBeVisible();
    }
    // The soonest train on platform 3 (Leaving, Berryessa) survives trimming.
    await expect(page.locator('section.platform[data-platform="3"] li.row').first().locator('.t1')).toHaveText('Leaving');
    // Each platform kept its soonest rows: what remains is a prefix of the sorted list.
    for (const p of [1, 2, 3, 4]) {
      const firsts = await page.locator(`section.platform[data-platform="${p}"] li.row .t1`).allTextContents();
      const mins = firsts.map((t) => (t === 'Leaving' ? 0 : parseInt(t, 10)));
      expect(mins).toEqual([...mins].sort((a, b) => a - b));
      expect(mins[0]).toBe(p === 3 ? 0 : p); // first train in the stub for that platform
    }
    await expectNoOverflow(page);
    await expectFontFloor(page, info);
  });

  // Revised fit-to-screen: long real names wrap (at most 2 lines, at "/"), side overflow never trims.
  for (const long of ['Warm Springs/South Fremont', 'Pleasant Hill/Contra Costa Centre', 'Oakland International Airport']) {
    test(`long destination "${long}" wraps instead of trimming rows`, async ({ page }, info) => {
      const platforms = stressPlatforms();
      platforms[0].departures.forEach((d) => { if (d.destination === 'SF Airport') d.destination = long; });
      platforms[3].departures.forEach((d) => { if (d.destination === 'OAK Airport') d.destination = long; });
      await page.route(API, (route) => route.fulfill({ json: payload(platforms) }));
      await page.goto('/');
      await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
      await expect(page.locator('#board')).toHaveAttribute('data-trimmed', '0');
      await expect(page.locator('li.row')).toHaveCount(16);
      await expect(page.locator('.dest', { hasText: long })).toHaveCount(2);
      await expectNoOverflow(page);
      await expectFontFloor(page, info);
    });
  }

  test('API text is rendered as text, invalid colors fall back to gray', async ({ page }) => {
    const evil = dep('<img src=x onerror="window.__xss=1">', 'RED', 4);
    evil.color = 'red;background:url(x)';
    await page.route(API, (route) => route.fulfill({ json: payload([{ platform: 1, directions: ['South'], departures: [evil] }]) }));
    await page.goto('/');
    await expect(page.locator('.dest')).toHaveText('<img src=x onerror="window.__xss=1">');
    expect(await page.locator('#board img').count()).toBe(0);
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    const bg = await page.locator('.bar').evaluate((e) => getComputedStyle(e).backgroundColor);
    expect(bg).toBe('rgb(122, 130, 140)'); // --line-unknown
  });
});

test.describe('states', () => {
  test('empty: ?station=12TH shows "No scheduled departures"', async ({ page }) => {
    await page.goto('/?station=12TH');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'empty');
    await expect(page.locator('#message')).toHaveText('No scheduled departures');
    await expect(page.locator('#message')).toBeVisible();
    await expect(page.locator('#station-name')).toHaveText('12th St./Oakland City Center');
    await expect(page.locator('#board')).toBeHidden();
    await expect(page.locator('#status')).toBeVisible();
    await expectNoOverflow(page);
  });

  test('unknown: ?station=ZZZZ shows the message and stops polling', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ');
    await openWithClock(page, api, '/?station=ZZZZ');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'unknown');
    await expect(page.locator('#message')).toHaveText('Unknown station "ZZZZ"');
    expect(api.count()).toBe(1);
    await advance(page, api, 60_000, 5000);
    expect(api.count()).toBe(1);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'unknown');
  });

  test('malformed ?station= never calls the API', async ({ page, api }) => {
    await page.goto('/?station=abc%3Cx');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'unknown');
    await expect(page.locator('#message')).toHaveText('Unknown station "ABC<X"');
    await page.waitForTimeout(300);
    expect(api.count()).toBe(0);
  });

  test('empty ?station= shows the default EMBR board, not unknown', async ({ page, api }) => {
    await page.goto('/?station=');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
    await expect(page.locator('#message')).not.toHaveText(/Unknown station/);
    expect(api.sent.every((u) => u.endsWith('/api/departures/EMBR'))).toBe(true);
  });

  test('lowercase ?station=embr is accepted', async ({ page }) => {
    await page.goto('/?station=embr');
    await expect(page.locator('#station-name')).toHaveText('Embarcadero');
  });

  test('waiting: server unreachable before first data, then recovers', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await page.route(API, (route) => route.abort());
    await openWithClock(page, api);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'waiting');
    await expect(page.locator('#message')).toHaveText('Can’t reach the board server');
    await page.unroute(API);
    await advance(page, api, POLL_MS);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
  });

  test('waiting: 502 before first data shows "Waiting for BART…"', async ({ page, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await page.route(API, (route) => route.fulfill({ status: 502, json: { error: 'upstream_unavailable' } }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'waiting');
    await expect(page.locator('#message')).toHaveText('Waiting for BART…');
  });
});

test.describe('freshness', () => {
  test('offline within one poll when /api is blocked', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await openWithClock(page, api);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'fresh');
    await page.route(API, (route) => route.abort());
    await advance(page, api, POLL_MS);
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'offline');
    await expect(page.locator('#status')).toHaveText(/^Offline · last update \d{1,2}:\d{2} [AP]M$/);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board'); // old rows stay up
    const color = await page.locator('#status').evaluate((e) => getComputedStyle(e).color);
    expect(color).toBe('rgb(255, 92, 92)'); // --error
  });

  test('slow server: request times out at 12 s and shows offline', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await openWithClock(page, api);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    const held = [];
    await page.route(API, (route) => { held.push(route); }); // never answered
    await page.clock.runFor(POLL_MS);
    await expect.poll(() => held.length).toBe(1);
    for (let i = 0; i < 12; i++) await page.clock.runFor(1000);
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'offline');
    // The next poll (15 s after the previous one started) is a fresh request, not an overlapping one.
    await page.clock.runFor(4000);
    await expect.poll(() => held.length).toBe(2);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('stale: true from the server shows amber "BART not responding"', async ({ page }) => {
    await page.route(API, (route) => route.fulfill({ json: payload(stressPlatforms(), { stale: true, ageSec: 20 }) }));
    await page.goto('/');
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'stale');
    await expect(page.locator('#status')).toHaveText(/^Updated \d+ s ago · BART not responding$/);
    const color = await page.locator('#status').evaluate((e) => getComputedStyle(e).color);
    expect(color).toBe('rgb(255, 176, 32)'); // --warn
    await expect(page.locator('#board')).not.toHaveClass(/is-dim/);
  });

  test('data older than 60 s is amber even when stale is false', async ({ page }) => {
    await page.route(API, (route) => route.fulfill({ json: payload(stressPlatforms(), { stale: false, ageSec: 75 }) }));
    await page.goto('/');
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'stale');
    await expect(page.locator('#status')).toHaveText(/^Updated 1 min ago/);
  });

  test('dim at 3 min, nodata at 10 min, recovery on the next poll', async ({ page, api, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    await openWithClock(page, api);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await page.route(API, (route) => route.abort());

    // The mock server caches ETDs for 20 s, so the data can already be up to 20 s old at load.
    await advance(page, api, 2 * 60_000 + 35_000, 5000); // 2:35 (+ up to 20 s server age < 3 min)
    await expect(page.locator('#board')).not.toHaveClass(/is-dim/);
    await advance(page, api, 30_000, 5000); // 3:05
    await expect(page.locator('#board')).toHaveClass(/is-dim/);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');

    await page.clock.fastForward(6 * 60_000 + 25_000); // 9:30
    await api.settle();
    await page.clock.runFor(1000);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await advance(page, api, 35_000, 5000); // 10:06
    await expect(page.locator('body')).toHaveAttribute('data-state', 'nodata');
    await expect(page.locator('#message')).toHaveText(/^No live data · last update \d{1,2}:\d{2} [AP]M$/);
    await expect(page.locator('#board')).toBeHidden();
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'offline');

    await page.unroute(API);
    await advance(page, api, POLL_MS);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#board')).not.toHaveClass(/is-dim/);
    await expect(page.locator('#status')).toHaveAttribute('data-freshness', 'fresh');
    await expect(page.locator('li.row')).toHaveCount(5);
  });
});

test.describe('fit-to-screen (code review)', () => {
  // A header-height change (station name wrapping because the clock got wider) must refit the
  // board even though no new payload arrives.
  test('clock 9:59 -> 10:00 PM wraps the station name and the board refits (no clipped rows)', async ({ page, api, consoleGuard }, info) => {
    consoleGuard.allowLoadFailure('/api/departures/');
    let stationName = 'San Francisco International Airport (SFO)';
    await page.route(API, (route) => route.fulfill({ json: payload(overloadPlatforms(), { name: stationName }) }));

    // Pass 1 (real clock): tune the name so it fits on one line next to "9:59 PM" but must wrap
    // next to "10:00 PM", at this viewport's actual fonts.
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    const tuned = await page.evaluate((base) => {
      const h1 = document.getElementById('station-name');
      const clock = document.getElementById('clock');
      const header = document.getElementById('header');
      const width = (el, text) => {
        const st = getComputedStyle(el);
        const s = document.createElement('span');
        for (const k of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontStretch', 'fontVariantNumeric', 'letterSpacing', 'textTransform']) s.style[k] = st[k];
        Object.assign(s.style, { whiteSpace: 'pre', position: 'absolute', visibility: 'hidden' });
        s.textContent = text;
        document.body.append(s);
        const w = s.getBoundingClientRect().width;
        s.remove();
        return w;
      };
      const gap = parseFloat(getComputedStyle(header).columnGap) || 0;
      const lo = header.clientWidth - gap - width(clock, '10:00 PM'); // wider than this: wraps at 10:00
      const hi = header.clientWidth - gap - width(clock, '9:59 PM'); // up to this: one line at 9:59
      const filler = `${base} Terminal Station Concourse Departures Board`;
      let n = 1;
      while (n < filler.length && width(h1, filler.slice(0, n + 1).trimEnd()) <= lo) n++;
      let name = filler.slice(0, n).trimEnd();
      while (width(h1, name) <= lo + 1) name += '.';
      return { name, w: width(h1, name), lo, hi };
    }, stationName);
    info.annotations.push({ type: 'tuned station name', description: JSON.stringify(tuned) });
    expect(tuned.w, 'tuned name must sit between the two wrap points').toBeLessThan(tuned.hi - 1);
    stationName = tuned.name;

    // Pass 2 (fake clock): 9:59:58 PM in Los Angeles, then step to 10:00:01 PM.
    const t = new Date('2026-12-07T21:59:58-08:00').getTime();
    await page.clock.install({ time: t });
    await page.clock.pauseAt(t + 200);
    await page.goto('/');
    await api.settle();
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#station-name')).toHaveText(stationName);
    await expect(page.locator('#clock')).toHaveText('9:59 PM');
    const lines = () => page.locator('#station-name').evaluate((e) => Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)));
    expect(await lines(), 'precondition: one-line station name at 9:59').toBe(1);
    await expectNoOverflow(page);

    await page.unroute(API);
    await page.route(API, (route) => route.abort()); // no new payload from here on
    const requestsBefore = api.count();
    for (let i = 0; i < 3; i++) {
      await page.clock.runFor(1000);
      await api.settle();
    }
    await page.clock.runFor(100); // let any rAF/ResizeObserver work run
    await expect(page.locator('#clock')).toHaveText('10:00 PM');
    expect(await lines(), 'precondition: station name wraps at 10:00').toBe(2);
    expect(api.count(), 'no new request in between').toBe(requestsBefore);

    const clipped = await page.evaluate(() => {
      const board = document.getElementById('board').getBoundingClientRect();
      return [...document.querySelectorAll('#board li.row')]
        .filter((r) => r.getBoundingClientRect().bottom > board.bottom + 0.5)
        .map((r) => r.querySelector('.dest')?.textContent);
    });
    expect(clipped, 'rows clipped by #board after the header grew').toEqual([]);
    await expectNoOverflow(page);
  });

  // Trimming must remove rows from the platform that is actually tallest in its grid row
  // (wrapped long names), not the one with the most rows.
  test('trim removes rows only from the tallest platform in its grid row', async ({ page }, info) => {
    await page.addInitScript(() => {
      window.__removals = [];
      const contentHeight = (sec) => {
        const rows = sec.querySelectorAll('li.row');
        const last = rows[rows.length - 1] ?? sec.querySelector('h2');
        return last.getBoundingClientRect().bottom - sec.getBoundingClientRect().top;
      };
      const record = (node) => {
        if (!(node instanceof Element) || !node.matches('li.row') || !node.isConnected) return;
        const sec = node.closest('section.platform');
        if (!sec) return;
        const top = sec.getBoundingClientRect().top;
        const peers = [...sec.parentElement.querySelectorAll('section.platform')]
          .filter((x) => Math.abs(x.getBoundingClientRect().top - top) < 1);
        window.__removals.push({
          platform: sec.dataset.platform,
          own: Math.round(contentHeight(sec)),
          rowMax: Math.round(Math.max(...peers.map(contentHeight))),
          peers: peers.map((x) => x.dataset.platform).join(','),
        });
      };
      const remove = Element.prototype.remove;
      Element.prototype.remove = function () { record(this); return remove.call(this); };
      const removeChild = Node.prototype.removeChild;
      Node.prototype.removeChild = function (child) { record(child); return removeChild.call(this, child); };
    });
    const longNames = ['Pleasant Hill/Contra Costa Centre', 'Warm Springs/South Fremont', 'Oakland International Airport'];
    const shortNames = ['Richmond', 'Antioch', 'Millbrae', 'Fremont', 'Daly City', 'MacArthur', 'Coliseum', 'Hayward'];
    const lines = Object.keys(COLORS);
    const platform = (n, names, count) => ({
      platform: n,
      directions: [n % 2 ? 'South' : 'North'],
      departures: Array.from({ length: count }, (_, i) => {
        const d = names[i % names.length];
        const line = lines[i % lines.length];
        return [dep(d, line, i * 3 + n), dep(d, line, i * 3 + n + 20)];
      }).flat().map((x, k) => ({ ...x, destination: x.destination + (k >= names.length * 2 ? ` ${Math.floor(k / (names.length * 2)) + 1}` : '') })),
    });
    // Grid rows: (1 | 2) and (3 | 4). Left: fewer rows with long wrapping names; right: more single-line rows.
    const platforms = [platform(1, longNames, 6), platform(2, shortNames, 8), platform(3, longNames, 6), platform(4, shortNames, 8)];
    await page.route(API, (route) => route.fulfill({ json: payload(platforms) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('#board')).toHaveAttribute('data-layout', 'columns');
    const trimmed = Number(await page.locator('#board').getAttribute('data-trimmed'));
    expect(trimmed, 'stub must be dense enough to force trimming').toBeGreaterThan(0);
    const removals = await page.evaluate(() => window.__removals);
    info.annotations.push({ type: 'removals', description: JSON.stringify(removals) });
    // If this fails, the app removes rows another way (e.g. re-render) and the hook needs updating.
    expect(removals.length, 'every trimmed row was observed').toBe(trimmed);
    const wrong = removals.filter((r) => r.own < r.rowMax - 0.5);
    expect(wrong, 'rows removed from a platform that was not the tallest in its grid row').toEqual([]);
    await expect(page.locator('section.platform')).toHaveCount(4);
    await expectNoOverflow(page);
  });
});

test.describe('polling', () => {
  test('5 visibilitychange events within 10 s cause at most 1 extra request', async ({ page, api }) => {
    await openWithClock(page, api);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
    const before = api.count();
    for (let i = 0; i < 5; i++) {
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await api.settle();
      await page.clock.runFor(2000); // 5 x 2 s = 10 s, before the regular poll at 15 s
      await api.settle();
    }
    expect(api.count() - before).toBeLessThanOrEqual(1);
  });

  test('polls 4 times per 60 s (every 15 s, not faster)', async ({ page, api }) => {
    await openWithClock(page, api);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    expect(api.count()).toBe(1); // the initial request
    const times = [];
    const before = api.count();
    for (let s = 1; s <= 60; s++) {
      await page.clock.runFor(1000);
      await api.settle();
      if (api.count() > before + times.length) times.push(s);
    }
    expect(api.count() - before).toBe(4);
    expect(times).toEqual([15, 30, 45, 60]);
  });
});

test.describe('portrait', () => {
  test.use({ viewport: { width: 820, height: 1180 } });
  test('820x1180 shows the rotate message and hides the board', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#rotate')).toBeVisible();
    await expect(page.locator('#rotate')).toHaveText('Rotate the iPad to landscape');
    await expect(page.locator('#board')).toBeHidden();
    await expect(page.locator('#station-name')).toBeHidden();
    const se = await page.evaluate(() => ({ h: document.scrollingElement.scrollHeight, ih: innerHeight }));
    expect(se.h).toBeLessThanOrEqual(se.ih);
  });

  test('rotating back to landscape shows the fitted board', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#rotate')).toBeVisible();
    await page.setViewportSize({ width: 1180, height: 820 });
    await expect(page.locator('#rotate')).toBeHidden();
    await expect(page.locator('li.row')).toHaveCount(5);
    await expectNoOverflow(page);
  });
});
