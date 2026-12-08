// Phase 4 specs: themes (Auto sun / Light / Dark / Schedule / System), the night palette, the
// fade, no flash on reload, contrast, persistence and no clutter. WebKit at both iPad Air sizes,
// mock server on 8181. Contract: docs/phases/PHASE-4.md ("Contracts", "Test plan").
//
// Time: the page does all theme maths on the America/Los_Angeles clock, whatever the browser's
// time zone, so every fake time below is written with an explicit Pacific offset (-08:00 PST,
// -07:00 PDT). Sun boundaries come from public/sun.js itself at Embarcadero's coordinates from
// the stations fixture (the same numbers the mock server puts in the departures payload).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  test, expect, API, DEFAULTS, DEFAULT_THEME, STORAGE_KEY, THEME_LAST_KEY, advance, payload, stressPlatforms,
} from './helpers.js';
import { sunTimes } from '../../public/sun.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const stationsFixture = JSON.parse(readFileSync(path.join(here, '..', 'fixtures', 'stations.json'), 'utf8'));
const embrRaw = stationsFixture.root.stations.station.find((st) => st.abbr === 'EMBR');
const EMBR = { lat: Number(embrRaw.gtfs_latitude), lon: Number(embrRaw.gtfs_longitude) };

const WHITE = 'rgb(255, 255, 255)';
const BLACK = 'rgb(0, 0, 0)';

const html = (page) => page.locator('html');
const sheet = (page) => page.locator('#settings');
const s = (over) => ({ ...DEFAULTS, ...over });
const th = (over) => ({ ...DEFAULT_THEME, ...over });

const clockFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' });
const pacificClock = (d) => clockFmt.format(d).replace(/\s/g, ' ');

/** Installs a paused fake clock at `at` (ms or ISO with offset), then loads `url`. */
async function openAt(page, api, at, url = '/') {
  const t = typeof at === 'number' ? at : new Date(at).getTime();
  await page.clock.install({ time: t - 1000 });
  await page.clock.pauseAt(t);
  await page.goto(url);
  await api.settle();
}

/** Seeds localStorage (first navigation only), like a board that saved `settings` earlier. */
async function seedLocal(page, settings, { pending = false } = {}) {
  const rec = { settings, savedAt: '2026-12-01T00:00:00.000Z', pending };
  await page.addInitScript(([k, v]) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    localStorage.setItem(k, v);
  }, [STORAGE_KEY, JSON.stringify(rec)]);
}

/** The same copy in localStorage and the (fake) server store, so startup has nothing to adopt. */
async function seedBoth(page, store, settings) {
  await seedLocal(page, settings);
  store.seed(settings, '2026-12-01T00:00:00.000Z');
}

const readLocal = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), STORAGE_KEY);

/** Holds the pointer still for 1.5 s of fake time (the hidden long-press), then waits for the sheet. */
async function openPanel(page) {
  const vp = page.viewportSize();
  await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2));
  await page.mouse.down();
  await page.clock.runFor(1500);
  await page.mouse.up();
  await expect(sheet(page)).toHaveAttribute('open', '');
  await expect(page.locator('.station-option')).toHaveCount(50);
}

async function expectTheme(page, theme, { night = false } = {}) {
  await expect(html(page)).toHaveAttribute('data-theme', theme);
  if (night) await expect(html(page)).toHaveAttribute('data-night', '');
  else await expect(html(page)).not.toHaveAttribute('data-night', /.*/);
}

const bodyBg = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const lastPut = (store) => store.puts.at(-1);

// ---------- WCAG contrast ----------

function parseColor(str) {
  const m = str.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`unparsed color ${str}`);
  const n = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r: n[0], g: n[1], b: n[2], a: n.length > 3 ? n[3] : 1 };
}
const over = (fg, bg) => ({
  r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1,
});
function luminance({ r, g, b }) {
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}
function ratio(fgStr, bgStr) {
  const bg = parseColor(bgStr);
  const fg = over(parseColor(fgStr), bg);
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Every token resolved to a computed rgb() string, through a probe element. */
function readTokens(page, names) {
  return page.evaluate((list) => {
    const probe = document.createElement('div');
    probe.style.display = 'none';
    document.body.append(probe);
    const out = {};
    for (const n of list) {
      probe.style.color = `var(${n})`;
      out[n] = getComputedStyle(probe).color;
    }
    probe.remove();
    return out;
  }, names);
}

const TOKENS = ['--bg', '--surface', '--sheet-bg', '--text', '--text-muted', '--text-dim', '--warn', '--error',
  '--control-bg', '--control-text', '--control-on-bg', '--control-on-text', '--placeholder', '--bar-outline'];

/** Text token / background token pairs from the plan (each must be >= 4.5:1). */
const PAIRS = [
  ['--text', '--bg'], ['--text-muted', '--bg'], ['--text-dim', '--bg'], ['--warn', '--bg'], ['--error', '--bg'],
  ['--text', '--sheet-bg'], ['--text-muted', '--sheet-bg'],
  ['--control-text', '--control-bg'], ['--control-on-text', '--control-on-bg'], ['--placeholder', '--control-bg'],
];

async function tokenRatios(page) {
  const t = await readTokens(page, TOKENS);
  return { tokens: t, ratios: Object.fromEntries(PAIRS.map(([f, b]) => [`${f} on ${b}`, +ratio(t[f], t[b]).toFixed(2)])) };
}

/**
 * Every visible element with its own text, inside `rootSel`: its color (with its own opacity)
 * against the first opaque background behind it. WCAG: 4.5:1, or 3:1 for large text
 * (>= 24 px, or >= 18.66 px bold).
 */
async function textContrastFailures(page, rootSel) {
  const items = await page.evaluate((sel) => {
    const out = [];
    for (const root of document.querySelectorAll(sel)) {
      for (const el of [root, ...root.querySelectorAll('*')]) {
        const own = [...el.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim());
        if (!own || !el.checkVisibility?.({ visibilityProperty: true, opacityProperty: true })) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        const cs = getComputedStyle(el);
        // Backgrounds from the element outwards, up to the first opaque one. The text's own
        // opacity (and that of ancestors in front of that background) fades the text only.
        const bgs = [];
        let opacity = 1;
        for (let e = el; e; e = e.parentElement) {
          const c = getComputedStyle(e);
          bgs.push(c.backgroundColor);
          const a = c.backgroundColor.match(/rgba\([^)]*,\s*([\d.]+)\)$/);
          const alpha = c.backgroundColor === 'transparent' ? 0 : a ? Number(a[1]) : 1;
          if (alpha === 1) break;
          opacity *= Number(c.opacity);
        }
        out.push({
          text: el.textContent.trim().slice(0, 40), cls: el.id ? `#${el.id}` : el.className, color: cs.color, opacity,
          bgs, size: parseFloat(cs.fontSize), weight: Number(cs.fontWeight) || 400,
        });
      }
    }
    return out;
  }, rootSel);
  const fails = [];
  for (const it of items) {
    // Composite the background stack from the back, then the text (with its own opacity) on top.
    let bg = { r: 0, g: 0, b: 0, a: 1 };
    const stack = it.bgs.map(parseColor);
    if (stack.at(-1).a === 1) bg = stack.at(-1);
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].a > 0) bg = over(stack[i], bg);
    const fg = parseColor(it.color);
    fg.a *= it.opacity;
    const bgStr = `rgb(${bg.r}, ${bg.g}, ${bg.b})`;
    const r = ratio(`rgba(${fg.r}, ${fg.g}, ${fg.b}, ${fg.a})`, bgStr);
    const large = it.size >= 24 || (it.size >= 18.66 && it.weight >= 700);
    const need = large ? 3 : 4.5;
    if (r < need) fails.push(`${it.cls} "${it.text}" ${it.color}x${it.opacity} on ${bgStr}: ${r.toFixed(2)} < ${need}`);
  }
  return { fails, checked: items.length };
}

// ---------- Specs ----------

test.describe('departures payload', () => {
  test('station has numeric lat/lon (mock EMBR)', async ({ request }) => {
    const res = await request.get('/api/departures/EMBR');
    expect(res.status()).toBe(200);
    const { station } = await res.json();
    expect(station).toEqual({ abbr: 'EMBR', name: 'Embarcadero', lat: EMBR.lat, lon: EMBR.lon });
  });
});

test.describe('each mode', () => {
  test('Light and Dark from the sheet: data-theme and body background follow, PUT carries the mode', async ({ page, api, settingsStore }) => {
    await openAt(page, api, '2026-12-07T21:30:00-08:00'); // after sunset: Auto (sun) is dark
    await expectTheme(page, 'dark');
    expect(await bodyBg(page)).toBe(BLACK);
    await openPanel(page);
    await expect(page.locator('.theme-option[data-mode="sun"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.theme-option[data-mode="light"]').click();
    await expectTheme(page, 'light');
    await expect(page.locator('.theme-option[data-mode="light"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.theme-option[data-mode="sun"]')).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => bodyBg(page)).toBe(WHITE); // real time: the 600 ms fade must finish
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: th({ mode: 'light' }) }));
    await expect(page.locator('#settings-theme-status')).toHaveText('Always light');
    await page.locator('.theme-option[data-mode="dark"]').click();
    await expectTheme(page, 'dark');
    await expect.poll(() => bodyBg(page)).toBe(BLACK);
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: th({ mode: 'dark' }) }));
    await expect(page.locator('#settings-theme-status')).toHaveText('Always dark');
    await expect(html(page)).toHaveAttribute('data-theme', 'dark');
  });

  // Phase 3 decision 2: a panel tap with overrides active saves what is shown plus the change.
  test('?theme=light overrides for one load and is not saved; a panel tap drops the query and saves what is shown', async ({ page, api, settingsStore }) => {
    await openAt(page, api, '2026-12-07T21:30:00-08:00', '/?theme=light');
    await expectTheme(page, 'light');
    expect(await bodyBg(page)).toBe(WHITE);
    expect(settingsStore.puts).toEqual([]);
    expect(await readLocal(page)).toBeNull();
    await openPanel(page);
    await expect(page.locator('.theme-option[data-mode="light"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.times-option[data-times="2"]').click();
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ timesPerRow: 2, theme: th({ mode: 'light' }) }));
    expect(new URL(page.url()).search).toBe('');
    await page.clock.runFor(1000);
    await expectTheme(page, 'light');
  });

  test('?theme=dark with nothing tapped: a reload without the query is back on the saved mode', async ({ page, api }) => {
    await openAt(page, api, '2026-12-07T12:00:00-08:00', '/?theme=dark');
    await expectTheme(page, 'dark');
    await page.goto('/');
    await api.settle();
    await page.clock.runFor(1000);
    await expectTheme(page, 'light'); // Auto (sun) at noon
  });

  test('a bad ?theme= value is ignored', async ({ page, api }) => {
    await openAt(page, api, '2026-12-07T12:00:00-08:00', '/?theme=purple');
    await expectTheme(page, 'light'); // Auto (sun) at noon
  });

  test('System: follows prefers-color-scheme, light -> dark within 1 s without a reload', async ({ page, settingsStore }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'system' }) }));
    await page.goto('/');
    await expectTheme(page, 'light');
    await page.evaluate(() => { window.__sameDocument = true; });
    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme), { timeout: 1000, intervals: [50] }).toBe('dark');
    expect(await page.evaluate(() => window.__sameDocument)).toBe(true);
    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme), { timeout: 1000, intervals: [50] }).toBe('light');
  });

  test('System from the sheet: status says it follows the iPad', async ({ page, api, settingsStore }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await expectTheme(page, 'light');
    await openPanel(page);
    await page.locator('.theme-option[data-mode="system"]').click();
    await expectTheme(page, 'dark');
    await expect(page.locator('#settings-theme-status')).toHaveText(/^Following the iPad setting/);
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: th({ mode: 'system' }) }));
  });
});

test.describe('schedule', () => {
  const sched = th({ mode: 'schedule', darkFrom: '19:00', darkTo: '07:00' });

  test('19:00-07:00: light at 18:59, dark at 19:00', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: sched }));
    await openAt(page, api, '2026-12-07T18:59:00-08:00');
    await expectTheme(page, 'light');
    await advance(page, api, 59_000); // 18:59:59
    await expectTheme(page, 'light');
    await advance(page, api, 1_000); // 19:00:00
    await expectTheme(page, 'dark');
  });

  test('19:00-07:00 crosses midnight: dark at 23:59, still dark after 00:00, light at 07:00', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: sched }));
    await openAt(page, api, '2026-12-07T23:59:30-08:00');
    await expectTheme(page, 'dark');
    await advance(page, api, 60_000); // 00:00:30 on Dec 8
    await expectTheme(page, 'dark');
    await page.clock.pauseAt(new Date('2026-12-08T06:59:00-08:00').getTime());
    await advance(page, api, 1_000);
    await expectTheme(page, 'dark');
    await advance(page, api, 59_000); // 07:00:00
    await expectTheme(page, 'light');
  });

  test('06:59 -> dark, 07:00 -> light (fresh load)', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: sched }));
    await openAt(page, api, '2026-12-08T06:59:00-08:00');
    await expectTheme(page, 'dark');
    await advance(page, api, 60_000);
    await expectTheme(page, 'light');
  });

  test('a range that does not cross midnight (09:00-17:00)', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'schedule', darkFrom: '09:00', darkTo: '17:00' }) }));
    await openAt(page, api, '2026-12-08T16:59:30-08:00');
    await expectTheme(page, 'dark');
    await advance(page, api, 31_000);
    await expectTheme(page, 'light');
  });

  test('steppers: + on From -> 7:30 PM and - on Until -> 6:30 AM, each saved in the PUT body', async ({ page, api, settingsStore }) => {
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await expect(page.locator('#settings-schedule')).toBeHidden();
    await page.locator('.theme-option[data-mode="schedule"]').click();
    await expect(page.locator('#settings-schedule')).toBeVisible();
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: sched }));
    await expect(page.locator('#settings-dark-from')).toHaveText('7:00 PM');
    await expect(page.locator('#settings-dark-to')).toHaveText('7:00 AM');
    await expect(page.locator('#settings-theme-status')).toHaveText('Light now · dark at 7:00 PM');
    for (const b of await page.locator('.schedule-step').all()) {
      const box = await b.boundingBox();
      expect(box.width, 'stepper width').toBeGreaterThanOrEqual(56);
      expect(box.height, 'stepper height').toBeGreaterThanOrEqual(56);
    }
    await page.locator('.schedule-step[data-field="darkFrom"][data-step="30"]').click();
    await expect(page.locator('#settings-dark-from')).toHaveText('7:30 PM');
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: { ...sched, darkFrom: '19:30' } }));
    await page.locator('.schedule-step[data-field="darkTo"][data-step="-30"]').click();
    await expect(page.locator('#settings-dark-to')).toHaveText('6:30 AM');
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: { ...sched, darkFrom: '19:30', darkTo: '06:30' } }));
    await expect(page.locator('#settings-theme-status')).toHaveText('Light now · dark at 7:30 PM');
    // Leaving Schedule hides the row but keeps the times.
    await page.locator('.theme-option[data-mode="light"]').click();
    await expect(page.locator('#settings-schedule')).toBeHidden();
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: { ...sched, mode: 'light', darkFrom: '19:30', darkTo: '06:30' } }));
  });

  test('Until + at 11:30 PM wraps to 12:00 AM', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'schedule', darkFrom: '06:30', darkTo: '23:30' }) }));
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await page.locator('.schedule-step[data-field="darkTo"][data-step="30"]').click();
    await expect(page.locator('#settings-dark-to')).toHaveText('12:00 AM');
    await expect.poll(() => lastPut(settingsStore)?.theme.darkTo).toBe('00:00');
  });

  test('a step that would make From equal Until skips one more step (both directions)', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'schedule', darkFrom: '06:30', darkTo: '07:00' }) }));
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await page.locator('.schedule-step[data-field="darkFrom"][data-step="30"]').click();
    await expect(page.locator('#settings-dark-from')).toHaveText('7:30 AM');
    await expect.poll(() => lastPut(settingsStore)?.theme).toEqual(th({ mode: 'schedule', darkFrom: '07:30', darkTo: '07:00' }));
    await page.locator('.schedule-step[data-field="darkTo"][data-step="30"]').click();
    await expect(page.locator('#settings-dark-to')).toHaveText('8:00 AM');
    await expect.poll(() => lastPut(settingsStore)?.theme).toEqual(th({ mode: 'schedule', darkFrom: '07:30', darkTo: '08:00' }));
  });

  test('From - at 12:00 AM wraps to 11:30 PM', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'schedule', darkFrom: '00:00', darkTo: '07:00' }) }));
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await page.locator('.schedule-step[data-field="darkFrom"][data-step="-30"]').click();
    await expect(page.locator('#settings-dark-from')).toHaveText('11:30 PM');
    await expect.poll(() => lastPut(settingsStore)?.theme.darkFrom).toBe('23:30');
  });
});

test.describe('Auto (sun) at Embarcadero', () => {
  const cases = [
    { name: 'winter 2026-12-21', day: { y: 2026, m: 12, d: 21 } },
    { name: 'summer 2026-06-21', day: { y: 2026, m: 6, d: 21 } },
  ];
  for (const c of cases) {
    const { sunrise, sunset } = sunTimes(c.day, EMBR.lat, EMBR.lon);

    test(`${c.name}: sunset ${pacificClock(sunset)} -> dark within 1 s`, async ({ page, api }, info) => {
      info.annotations.push({ type: 'sunset', description: sunset.toISOString() });
      await openAt(page, api, sunset.getTime() - 60_000);
      await expectTheme(page, 'light');
      await expect(page.locator('#station-name')).toHaveText('Embarcadero');
      await advance(page, api, 58_000); // sunset - 2 s
      await expectTheme(page, 'light');
      await advance(page, api, 3_000); // sunset + 1 s
      await expectTheme(page, 'dark');
      await advance(page, api, 60_000);
      await expectTheme(page, 'dark');
    });

    test(`${c.name}: sunrise ${pacificClock(sunrise)} -> light within 1 s`, async ({ page, api }, info) => {
      info.annotations.push({ type: 'sunrise', description: sunrise.toISOString() });
      await openAt(page, api, sunrise.getTime() - 60_000);
      await expectTheme(page, 'dark');
      await advance(page, api, 58_000);
      await expectTheme(page, 'dark');
      await advance(page, api, 3_000);
      await expectTheme(page, 'light');
      await advance(page, api, 60_000);
      await expectTheme(page, 'light');
    });
  }

  test('status line names the next change (Dec 7 noon: dark at sunset)', async ({ page, api }) => {
    const { sunset } = sunTimes({ y: 2026, m: 12, d: 7 }, EMBR.lat, EMBR.lon);
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await expect(page.locator('#settings-theme-status')).toHaveText(`Light now · dark at ${pacificClock(sunset)}`);
  });

  test('uses the payload station coordinates (a far-east stub station flips earlier than EMBR)', async ({ page, api }) => {
    // Same Pacific clock, coordinates 15 degrees east: sunset about an hour before EMBR's.
    const day = { y: 2026, m: 12, d: 21 };
    const east = { lat: EMBR.lat, lon: EMBR.lon + 15 };
    const eastSunset = sunTimes(day, east.lat, east.lon).sunset;
    const embrSunset = sunTimes(day, EMBR.lat, EMBR.lon).sunset;
    expect(embrSunset - eastSunset).toBeGreaterThan(30 * 60_000);
    await page.route(API, (route) => route.fulfill({ json: payload(stressPlatforms(), { name: 'East', abbr: 'EMBR', coords: east }) }));
    await openAt(page, api, eastSunset.getTime() + 60_000);
    await expectTheme(page, 'dark');
  });
});

test.describe('fade and no flash', () => {
  test('a change sets data-theme-fading for ~700 ms; none on first load', async ({ page, api }) => {
    await page.addInitScript(() => {
      window.__fadeSeen = false;
      new MutationObserver(() => {
        if (document.documentElement.hasAttribute('data-theme-fading')) window.__fadeSeen = true;
      }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-theme-fading'] });
    });
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await expectTheme(page, 'light');
    await advance(page, api, 3_000);
    expect(await page.evaluate(() => window.__fadeSeen), 'fade on first load').toBe(false);
    await openPanel(page);
    await page.locator('.theme-option[data-mode="dark"]').click();
    await expect(html(page)).toHaveAttribute('data-theme-fading', '');
    await page.clock.runFor(600);
    await expect(html(page)).toHaveAttribute('data-theme-fading', '');
    await page.clock.runFor(150);
    await expect(html(page)).not.toHaveAttribute('data-theme-fading', /.*/);
    // The fade rule transitions colors while the attribute is set.
    await page.locator('.theme-option[data-mode="light"]').click();
    const tr = await page.evaluate(() => getComputedStyle(document.body).transitionProperty);
    expect(tr).toContain('background-color');
  });

  test('no fade with prefers-reduced-motion: reduce', async ({ page, api }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await page.locator('.theme-option[data-mode="dark"]').click();
    await expectTheme(page, 'dark');
    await expect(html(page)).not.toHaveAttribute('data-theme-fading', /.*/);
  });

  test('reload in the light theme is light before the body is parsed (boot script), never dark', async ({ page, api }) => {
    await page.emulateMedia({ colorScheme: 'dark' }); // nothing may fall back to the system scheme
    await openAt(page, api, '2026-12-07T21:30:00-08:00'); // after sunset: only the setting makes it light
    await openPanel(page);
    await page.locator('.theme-option[data-mode="light"]').click();
    await expectTheme(page, 'light');
    await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), THEME_LAST_KEY)).toBe(JSON.stringify({ theme: 'light', night: false, until: null }));
    await page.addInitScript(() => {
      const log = [];
      window.__themeLog = log;
      const rec = (why) => {
        const r = document.documentElement;
        log.push({ why, theme: r?.getAttribute('data-theme') ?? null, fading: !!r?.hasAttribute('data-theme-fading'), body: !!document.body });
      };
      let sawBody = false;
      new MutationObserver((muts) => {
        for (const m of muts) if (m.type === 'attributes' && m.target === document.documentElement) rec('attr');
        if (!sawBody && document.body) { sawBody = true; rec('body'); }
      }).observe(document, { attributes: true, childList: true, subtree: true, attributeFilter: ['data-theme', 'data-theme-fading'] });
      document.addEventListener('DOMContentLoaded', () => {
        window.__dclBg = getComputedStyle(document.body).backgroundColor;
        rec('dcl');
      });
    });
    await page.reload();
    await api.settle();
    await page.clock.runFor(2000);
    const log = await page.evaluate(() => window.__themeLog);
    const atBody = log.find((e) => e.why === 'body');
    expect(atBody, JSON.stringify(log)).toBeTruthy();
    expect(atBody.theme, 'data-theme when <body> is created').toBe('light');
    expect(log.filter((e) => e.body).map((e) => e.theme), 'every value once the body exists').not.toContain('dark');
    expect(log.some((e) => e.fading), 'fade on reload').toBe(false);
    expect(await page.evaluate(() => window.__dclBg)).toBe(WHITE);
    await expectTheme(page, 'light');
  });

  test('a corrupt saved theme is ignored without errors', async ({ page, api }) => {
    await page.addInitScript((k) => localStorage.setItem(k, '{not json'), THEME_LAST_KEY);
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await expectTheme(page, 'light');
  });
});

test.describe('night palette', () => {
  test('off by default: no data-night at 23:30 in the dark theme', async ({ page, api }) => {
    await openAt(page, api, '2026-12-07T23:30:00-08:00');
    await expectTheme(page, 'dark', { night: false });
  });

  test('on: data-night at 23:30, gone at 05:00', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'dark', nightDim: true }) }));
    await openAt(page, api, '2026-12-07T23:30:00-08:00');
    await expectTheme(page, 'dark', { night: true });
    await page.clock.pauseAt(new Date('2026-12-08T04:59:00-08:00').getTime());
    await advance(page, api, 1_000);
    await expectTheme(page, 'dark', { night: true });
    await advance(page, api, 60_000); // 05:00:01
    await expectTheme(page, 'dark', { night: false });
  });

  test('on: starts at 23:00 (Auto sun, dark after sunset)', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ nightDim: true }) }));
    await openAt(page, api, '2026-12-07T22:59:30-08:00');
    await expectTheme(page, 'dark', { night: false });
    await advance(page, api, 31_000);
    await expectTheme(page, 'dark', { night: true });
  });

  test('on: never in the light theme', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'light', nightDim: true }) }));
    await openAt(page, api, '2026-12-07T23:30:00-08:00');
    await expectTheme(page, 'light', { night: false });
  });

  test('toggle from the sheet: On applies at once and is saved; Off removes it', async ({ page, api, settingsStore }) => {
    await openAt(page, api, '2026-12-07T23:30:00-08:00');
    await openPanel(page);
    await expect(page.locator('.night-option[data-night="off"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.night-option[data-night="on"]').click();
    await expectTheme(page, 'dark', { night: true });
    await expect(page.locator('.night-option[data-night="on"]')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: th({ nightDim: true }) }));
    await expect(page.locator('#settings-theme-status')).toHaveText(/^Dark now · dimmed · light at \d{1,2}:\d{2} AM$/);
    await page.locator('.night-option[data-night="off"]').click();
    await expectTheme(page, 'dark', { night: false });
    await expect.poll(() => lastPut(settingsStore)).toEqual(s({ theme: th({ nightDim: false }) }));
  });
});

test.describe('contrast (WCAG, computed styles)', () => {
  const variants = [
    { name: 'dark', at: '2026-12-07T12:00:00-08:00', url: '/?theme=dark', theme: 'dark', night: false },
    { name: 'light', at: '2026-12-07T21:30:00-08:00', url: '/?theme=light', theme: 'light', night: false },
    { name: 'night', at: '2026-12-07T23:30:00-08:00', url: '/', theme: 'dark', night: true, seed: th({ mode: 'dark', nightDim: true }) },
  ];
  for (const v of variants) {
    test(`${v.name}: text tokens >= 4.5:1, rendered board and sheet text pass`, async ({ page, api, settingsStore }, info) => {
      if (v.seed) await seedBoth(page, settingsStore, s({ theme: v.seed }));
      await openAt(page, api, v.at, v.url);
      await expectTheme(page, v.theme, { night: v.night });
      const { tokens, ratios } = await tokenRatios(page);
      info.annotations.push({ type: `${v.name} tokens`, description: JSON.stringify(tokens) });
      info.annotations.push({ type: `${v.name} ratios`, description: JSON.stringify(ratios) });
      const low = Object.entries(ratios).filter(([, r]) => r < 4.5);
      expect(low, `${v.name}: token pairs under 4.5:1`).toEqual([]);
      if (v.theme === 'light') {
        expect(tokens['--bg']).toBe(WHITE);
        const outline = +ratio(tokens['--bar-outline'], tokens['--bg']).toFixed(2);
        info.annotations.push({ type: 'light bar outline vs white', description: String(outline) });
        expect(outline, 'light bar outline vs white').toBeGreaterThanOrEqual(3);
        const shadow = await page.locator('.bar').first().evaluate((e) => getComputedStyle(e).boxShadow);
        expect(shadow, '.bar draws the outline').toContain(tokens['--bar-outline']);
        expect(parseFloat(shadow.match(/(\d+(\.\d+)?)px\s*$/)?.[1] ?? shadow.split('px').at(-2)), 'outline width').toBeGreaterThanOrEqual(1);
      }
      const board = await textContrastFailures(page, '#app');
      expect(board.checked).toBeGreaterThan(5);
      expect(board.fails, `${v.name}: board text`).toEqual([]);
      await openPanel(page);
      await page.clock.runFor(1000);
      const sh = await textContrastFailures(page, '#settings');
      info.annotations.push({ type: `${v.name} sheet text elements checked`, description: String(sh.checked) });
      expect(sh.checked).toBeGreaterThan(20);
      expect(sh.fails, `${v.name}: sheet text`).toEqual([]);
    });
  }
});

test.describe('persistence', () => {
  test('choose Light, reload: light again from localStorage (server copy wiped)', async ({ page, api, settingsStore }) => {
    await openAt(page, api, '2026-12-07T21:30:00-08:00');
    await openPanel(page);
    await page.locator('.theme-option[data-mode="light"]').click();
    await expect.poll(async () => (await readLocal(page))?.pending).toBe(false);
    expect((await readLocal(page)).settings).toEqual(s({ theme: th({ mode: 'light' }) }));
    settingsStore.seed(null);
    await page.reload();
    await api.settle();
    await page.clock.runFor(1000);
    await expectTheme(page, 'light');
  });

  test('choose Light, clear localStorage, reload: light again from the server copy', async ({ page, api, settingsStore }) => {
    await openAt(page, api, '2026-12-07T21:30:00-08:00');
    await openPanel(page);
    await page.locator('.theme-option[data-mode="light"]').click();
    await expect.poll(() => settingsStore.writes).toBe(1);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await api.settle();
    await page.clock.runFor(1000);
    await expectTheme(page, 'light');
    await expect.poll(async () => (await readLocal(page))?.settings).toEqual(s({ theme: th({ mode: 'light' }) }));
  });

  test('a 4-key copy saved before Phase 4 still loads, with the default theme', async ({ page, api, settingsStore }) => {
    const old = { station: 'MONT', platform: null, direction: null, timesPerRow: 2 };
    await seedLocal(page, old);
    settingsStore.seed(old, '2026-12-01T00:00:00.000Z');
    await openAt(page, api, '2026-12-07T21:30:00-08:00');
    await expect(page.locator('#station-name')).toHaveText('Montgomery St.');
    await expectTheme(page, 'dark'); // DEFAULT_THEME: Auto (sun), after sunset
    expect(settingsStore.puts).toEqual([]);
    await openPanel(page);
    await expect(page.locator('.theme-option[data-mode="sun"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.theme-option[data-mode="light"]').click();
    await expect.poll(() => lastPut(settingsStore)).toEqual({ ...old, theme: th({ mode: 'light' }) });
  });
});

test.describe('no clutter', () => {
  for (const mode of ['light', 'dark']) {
    test(`closed board (${mode}) has no controls and nothing visible outside header, board and footer`, async ({ page }) => {
      await page.goto(`/?theme=${mode}`);
      await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
      await expectTheme(page, mode);
      await expect(page.locator('button, input, select, textarea, a[href], output, [role="button"]')).toHaveCount(0);
      const extra = await page.evaluate(() => [...document.body.querySelectorAll('*')]
        .filter((e) => e.checkVisibility?.() && e.getBoundingClientRect().width > 0)
        .filter((e) => !e.closest('#header, #board, #status') && !['app', 'header', 'board', 'status'].includes(e.id))
        .map((e) => e.id || e.className || e.tagName));
      expect(extra).toEqual([]);
    });
  }

  test('after the sheet closes, no theme control is visible', async ({ page, api }) => {
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await page.locator('#settings-done').click();
    await expect(sheet(page)).not.toHaveAttribute('open', /.*/);
    await expect(page.locator('button:visible, output:visible, input:visible')).toHaveCount(0);
  });
});

test.describe('sheet layout', () => {
  test('Done is visible and not covered with the Schedule row shown; the controls column scrolls', async ({ page, api, settingsStore }) => {
    await seedBoth(page, settingsStore, s({ theme: th({ mode: 'schedule' }) }));
    await openAt(page, api, '2026-12-07T12:00:00-08:00');
    await openPanel(page);
    await expect(page.locator('#settings-schedule')).toBeVisible();
    const vp = page.viewportSize();
    const done = page.locator('#settings-done');
    await expect(done).toBeInViewport({ ratio: 1 });
    const box = await done.boundingBox();
    expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [box.x + box.width / 2, box.y + box.height / 2]);
    expect(hit, 'Done is the element at its own center').toBe('settings-done');
    // Every theme control can be reached by scrolling the controls column (never by the page).
    const scroll = await page.locator('.sheet-scroll').evaluate((e) => ({ sh: e.scrollHeight, ch: e.clientHeight, oy: getComputedStyle(e).overflowY }));
    expect(scroll.oy).toBe('auto');
    await page.locator('#settings-theme-status').scrollIntoViewIfNeeded();
    await expect(page.locator('#settings-theme-status')).toBeInViewport();
    await expect(page.locator('.night-option[data-night="on"]')).toBeInViewport();
    await expect(done).toBeInViewport({ ratio: 1 });
    const se = await page.evaluate(() => ({ h: document.scrollingElement.scrollHeight, ih: innerHeight }));
    expect(se.h).toBeLessThanOrEqual(se.ih);
  });
});
