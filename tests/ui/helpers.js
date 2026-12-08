// Shared Playwright fixtures and helpers for tests/ui/*.spec.js. Not a spec file itself.
//
// Settings isolation (Phase 3): every spec shares one mock server on 8181 whose settings store is
// in memory, so a PUT from one spec would leak into every other spec that loads `/` with empty
// localStorage. The auto `settingsStore` fixture therefore routes /api/settings for every page to
// a per-test fake store. Only a spec that sets `test.use({ realSettings: true })` talks to the real
// server store (see the "real server store" describe block in settings.spec.js).
import { test as base, expect } from '@playwright/test';

export const API = '**/api/departures/*';
export const SETTINGS_API = '**/api/settings';
export const POLL_MS = 15_000;
/** Phase 4: what a settings copy without `theme` (saved before Phase 4) reads back as. */
export const DEFAULT_THEME = Object.freeze({ mode: 'sun', darkFrom: '19:00', darkTo: '07:00', nightDim: false });
export const DEFAULTS = Object.freeze({ station: 'EMBR', platform: null, direction: null, timesPerRow: 3, theme: DEFAULT_THEME });
export const STORAGE_KEY = 'bartBoard.settings.v1';
export const THEME_LAST_KEY = 'bartBoard.theme.last';

const REQUIRED = ['station', 'platform', 'direction', 'timesPerRow'];
const OPTIONAL = ['theme'];
const THEME_KEYS = Object.keys(DEFAULT_THEME);
const THEME_MODES = ['sun', 'light', 'dark', 'schedule', 'system'];
const TIME_RE = /^([01]\d|2[0-3]):(00|30)$/;

function validTheme(t) {
  if (!t || typeof t !== 'object' || Array.isArray(t)) return false;
  const keys = Object.keys(t);
  if (keys.length !== THEME_KEYS.length || !keys.every((k) => THEME_KEYS.includes(k))) return false;
  return THEME_MODES.includes(t.mode) &&
    typeof t.darkFrom === 'string' && TIME_RE.test(t.darkFrom) &&
    typeof t.darkTo === 'string' && TIME_RE.test(t.darkTo) &&
    t.darkFrom !== t.darkTo &&
    typeof t.nightDim === 'boolean';
}

/**
 * Same rules as the app's validate(), minus the station list (the fake store is only a stand-in).
 * The 4 v1 keys are required; `theme` is optional (strict sub-keys when present); unknown keys
 * are rejected. Returns the copy the real server would return (theme filled in), or null.
 */
export function normalizeSettings(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return null;
  const keys = Object.keys(s);
  if (!REQUIRED.every((k) => keys.includes(k))) return null;
  if (!keys.every((k) => REQUIRED.includes(k) || OPTIONAL.includes(k))) return null;
  const ok = /^[A-Z0-9]{4}$/.test(s.station) &&
    (s.platform === null || (Number.isInteger(s.platform) && s.platform >= 1 && s.platform <= 9)) &&
    (s.direction === null || s.direction === 'North' || s.direction === 'South') &&
    (s.timesPerRow === 2 || s.timesPerRow === 3) &&
    (!Object.hasOwn(s, 'theme') || validTheme(s.theme));
  if (!ok) return null;
  const { station, platform, direction, timesPerRow } = s;
  return { station, platform, direction, timesPerRow, theme: { ...(s.theme ?? DEFAULT_THEME) } };
}

export const test = base.extend({
  /** Set to true (test.use) to let /api/settings reach the real mock-server store. */
  realSettings: [false, { option: true }],

  /**
   * Every spec collects console errors and page errors and fails on any of them.
   * A spec may allow the browser's own "Failed to load resource" line, and only for the
   * URL it blocks or expects a 404 from, by calling allowLoadFailure(substring).
   */
  consoleGuard: [
    async ({ page }, use) => {
      const guard = attachConsoleGuard(page);
      await use(guard);
      expect(guard.errors, 'console errors/warnings').toEqual([]);
    },
    { auto: true },
  ],

  /**
   * Per-test fake for GET/PUT /api/settings. seed() sets what GET returns; puts holds every PUT
   * body. savedAt values are deterministic and increase with each write.
   */
  settingsStore: [
    async ({ page, realSettings }, use) => {
      const store = {
        settings: null,
        savedAt: null,
        puts: [],
        gets: 0,
        writes: 0,
        seed(settings, savedAt = '2026-12-07T12:00:00.000Z') {
          store.settings = settings;
          store.savedAt = settings ? savedAt : null;
        },
      };
      if (!realSettings) {
        await page.route(SETTINGS_API, async (route) => {
          const req = route.request();
          if (req.method() === 'GET') {
            store.gets++;
            // Like the real server: a seeded copy is validated and returned with theme filled in.
            const settings = store.settings === null ? null : normalizeSettings(store.settings);
            return route.fulfill({ json: { settings, savedAt: settings ? store.savedAt : null } });
          }
          if (req.method() === 'PUT') {
            let body;
            try {
              body = req.postDataJSON();
            } catch {
              return route.fulfill({ status: 400, json: { error: 'bad_request' } });
            }
            store.puts.push(body);
            const settings = normalizeSettings(body);
            if (!settings) return route.fulfill({ status: 400, json: { error: 'invalid_settings' } });
            store.writes++;
            store.settings = settings;
            store.savedAt = new Date(Date.UTC(2026, 11, 7, 13, 0, store.writes)).toISOString();
            return route.fulfill({ json: { settings, savedAt: store.savedAt } });
          }
          return route.fulfill({ status: 405, json: { error: 'method_not_allowed' } });
        });
      }
      await use(store);
    },
    { auto: true },
  ],

  /**
   * Opt-in, for checking that specs don't depend on the time of day (Phase 4 default theme is
   * 'sun'): with UI_THEME_SHIFT_H=<hours> set, theme.js is served with resolveTheme's `now`
   * shifted by that many hours, so the board resolves the theme as if it were that much later.
   * Only the theme sees the shift; clocks, polling and data ages are unchanged. Off by default;
   * the served file is unchanged when the variable is not set. Not for theme.spec.js.
   */
  themeShift: [
    async ({ page }, use) => {
      const hours = Number(process.env.UI_THEME_SHIFT_H ?? 0);
      if (hours) {
        await page.route('**/theme.js', async (route) => {
          const res = await route.fetch();
          const src = await res.text();
          const sig = 'export function resolveTheme({ theme, now, coords, systemDark }) {';
          if (!src.includes(sig)) throw new Error('UI_THEME_SHIFT_H: resolveTheme signature changed');
          const patched = src.replace(sig, `${sig}\n  now = new Date((now instanceof Date ? now : new Date()).getTime() + ${hours * 3_600_000});`);
          return route.fulfill({ response: res, body: patched });
        });
      }
      await use(hours);
    },
    { auto: true },
  ],

  /** Tracks /api/departures requests. */
  api: async ({ page }, use) => {
    const sent = [];
    const pending = new Set();
    const failed = [];
    const isApi = (r) => r.url().includes('/api/departures/');
    page.on('request', (r) => {
      if (!isApi(r)) return;
      sent.push(r.url());
      pending.add(r);
    });
    page.on('requestfinished', (r) => pending.delete(r));
    page.on('requestfailed', (r) => {
      if (isApi(r)) failed.push(r.url());
      pending.delete(r);
    });
    await use({
      sent,
      failed,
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

export { expect };

/** Console/page-error collector, also usable on pages from extra contexts. */
export function attachConsoleGuard(page) {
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
  return { errors, allowLoadFailure: (s) => allowed.push(s) };
}

/**
 * Advances the fake clock in 1 s steps, letting in-flight requests finish between steps,
 * so the 12 s fetch timeout never fires just because the clock jumped.
 */
export async function advance(page, api, ms, step = 1000) {
  for (let done = 0; done < ms; done += step) {
    await page.clock.runFor(Math.min(step, ms - done));
    await api.settle();
  }
}

/** Installs a paused fake clock, then loads the page and waits for the first response. */
export async function openWithClock(page, api, url = '/') {
  const t0 = new Date('2026-12-07T21:30:00-08:00').getTime();
  await page.clock.install({ time: t0 });
  await page.clock.pauseAt(t0 + 1000);
  await page.goto(url);
  await api.settle();
}

// ---------- Stub data (test-only) ----------

export const COLORS = {
  RED: '#ff0000', YELLOW: '#ffff33', BLUE: '#0099cc', GREEN: '#339933',
  ORANGE: '#ff9933', BEIGE: '#d5cfa3',
};

export function dep(destination, line, minutes, cars = 8) {
  const leaving = minutes === 'Leaving';
  return {
    destination, destinationAbbr: destination.slice(0, 4).toUpperCase(),
    minutes: leaving ? 0 : minutes, leaving, cars, line, color: COLORS[line] ?? null,
    bikes: true, delayMinutes: 0, delayed: false, cancelled: false, limited: false,
  };
}

export function payload(platforms, { stale = false, ageSec = 5, name = 'San Francisco International Airport (SFO)', abbr = 'SFIA', coords = null } = {}) {
  const now = Date.now();
  return {
    station: coords ? { abbr, name, lat: coords.lat, lon: coords.lon } : { abbr, name },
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
export function stressPlatforms() {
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
export function overloadPlatforms() {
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
export async function expectNoOverflow(page) {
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
export async function boardFonts(page) {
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
export async function expectFontFloor(page, info) {
  const f = await boardFonts(page);
  info.annotations.push({ type: 'board fonts (px)', description: JSON.stringify(f) });
  expect(f.dest, 'smallest destination font').toBeGreaterThanOrEqual(23);
  expect(f.min, 'smallest board font').toBeGreaterThanOrEqual(16);
}
