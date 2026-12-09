// Phase 6 specs: useful extras, still clutter-free. Advisory banner (on by default, auto-hidden),
// delay/cancellation styling, and the opt-in extras: elevator outage line, bike icon, walk-time
// "Leave now". WebKit at both iPad Air landscape sizes, mock server on 8181 (bsa.json has one
// BART-wide advisory, elev.json lists DUBL and MCAR). Contract: docs/phases/PHASE-6.md.
//
// Timing specs use a paused page.clock. The banner's refit runs on requestAnimationFrame, which the
// paused clock holds, so layout/fit specs use the real clock and poll until the refit has run.
import {
  test as base, expect, API, STORAGE_KEY, DEFAULTS, DEFAULT_EXTRAS,
  dep, payload, stressPlatforms, overloadPlatforms, expectNoOverflow, expectFontFloor,
  advisory, advisoriesBody, elevatorsBody, routeAdvisories, routeElevators, seedSettings,
  ADVISORIES_API, ELEVATORS_API,
} from './helpers.js';

const BSA_TEXT = 'Expect 30-minute delays starting at 9pm each night on Sunday-Thursday for riders traveling ' +
  'between Millbrae, SFO, and Daly City stations due to planned train control modernization construction work.';
const LONG_TEXT = 'Major delays systemwide due to an earlier equipment problem on the track near West Oakland. ' +
  'Trains are single tracking between Lake Merritt and Fruitvale and riders should expect delays of up to ' +
  '40 minutes in the Richmond, Antioch, Berryessa, Dublin/Pleasanton and SFO/Millbrae directions. Mutual aid ' +
  'buses are running between affected stations; please allow extra travel time and listen for announcements.';

/** Tracks every /api/* request (to settle the fake clock) and counts the Phase 6 feeds. */
const test = base.extend({
  net: async ({ page }, use) => {
    const pending = new Set();
    const sent = [];
    const isApi = (r) => new URL(r.url()).pathname.startsWith('/api/');
    page.on('request', (r) => { if (isApi(r)) { pending.add(r); sent.push(new URL(r.url()).pathname); } });
    page.on('requestfinished', (r) => pending.delete(r));
    page.on('requestfailed', (r) => pending.delete(r));
    await use({
      count: (path) => sent.filter((p) => p === path).length,
      async settle() {
        const end = Date.now() + 5000;
        while (pending.size > 0 && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
        await new Promise((r) => setTimeout(r, 30));
      },
    });
  },
});

const ADV = '/api/advisories';
const ELEV = '/api/elevators';
const banner = (page) => page.locator('#advisory');
const bannerText = (page) => page.locator('#advisory-text');
const bannerCount = (page) => page.locator('#advisory-count');
const elevator = (page) => page.locator('#elevator');
const sheet = (page) => page.locator('#settings');
const readLocal = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), STORAGE_KEY);
const withExtras = (over, base = {}) => ({ ...DEFAULTS, ...base, extras: { ...DEFAULT_EXTRAS, ...over } });

/** Fake clock at `iso` (paused 1 s later), load, let every /api request finish. */
async function openAt(page, net, url = '/', iso = '2026-12-07T21:30:00-08:00') {
  const t0 = new Date(iso).getTime();
  await page.clock.install({ time: t0 });
  await page.clock.pauseAt(t0 + 1000);
  await page.goto(url);
  await net.settle();
}

/** Runs the fake clock in 1 s steps, letting all /api requests finish between steps. */
async function run(page, net, ms, step = 1000) {
  for (let done = 0; done < ms; done += step) {
    await page.clock.runFor(Math.min(step, ms - done));
    await net.settle();
  }
}

async function longPress(page) {
  const vp = page.viewportSize();
  await page.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2));
  await page.mouse.down();
  await page.clock.runFor(1500);
  await page.mouse.up();
  await expect(sheet(page)).toHaveAttribute('open', '');
}

/** Header / board / footer stack without overlap, inside the viewport; banner inside the header. */
async function expectStacked(page) {
  const r = await page.evaluate(() => {
    const box = (id) => {
      const e = document.getElementById(id);
      if (!e || e.hidden || !e.checkVisibility()) return null;
      const b = e.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right };
    };
    return {
      vw: innerWidth, vh: innerHeight, header: box('header'), advisory: box('advisory'), name: box('station-name'),
      board: box('board'), message: box('message'), foot: box('foot'), elevator: box('elevator'), status: box('status'),
    };
  });
  const tol = 0.5;
  const main = r.board ?? r.message;
  expect(r.header.bottom, 'header above the board').toBeLessThanOrEqual(main.top + tol);
  expect(main.bottom, 'board above the footer').toBeLessThanOrEqual(r.foot.top + tol);
  expect(r.foot.bottom, 'footer inside the viewport').toBeLessThanOrEqual(r.vh + tol);
  expect(r.header.top, 'header inside the viewport').toBeGreaterThanOrEqual(-tol);
  if (r.advisory) {
    expect(r.advisory.top, 'banner inside header').toBeGreaterThanOrEqual(r.header.top - tol);
    expect(r.advisory.bottom, 'banner inside header').toBeLessThanOrEqual(r.header.bottom + tol);
    expect(r.advisory.right, 'banner inside viewport').toBeLessThanOrEqual(r.vw + tol);
    expect(r.advisory.top, 'banner below the station name').toBeGreaterThanOrEqual(r.name.bottom - tol);
  }
  if (r.elevator) {
    expect(r.elevator.bottom, 'elevator line above the status line').toBeLessThanOrEqual(r.status.top + tol);
    expect(r.elevator.top, 'elevator line below the board').toBeGreaterThanOrEqual(main.bottom - tol);
  }
  return r;
}

/** Real clock: the banner/footer line can arrive after the first fit; wait for the refit. */
async function expectFitsEventually(page) {
  await expect(async () => {
    await expectNoOverflow(page);
    await expectStacked(page);
  }).toPass({ timeout: 5000 });
}

// ---------- Advisory banner ----------

test.describe('advisory banner', () => {
  test('PLAN acceptance: the mock advisory (bsa.json) shows as a banner in the header', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(banner(page)).toBeVisible();
    await expect(banner(page)).toHaveAttribute('role', 'status');
    await expect(bannerText(page)).toHaveText(BSA_TEXT);
    await expect(bannerCount(page)).toBeHidden();
    await expect(banner(page)).not.toHaveClass(/is-multi/);
    expect(await page.locator('#header #advisory').count()).toBe(1);
    // Still no controls on the board.
    await expect(page.locator('button, input, select, textarea, a[href]')).toHaveCount(0);
  });

  test('PLAN acceptance: the no-advisory payload ("No delays reported." → []) shows nothing, through several polls', async ({ page, net }) => {
    await routeAdvisories(page, []);
    await openAt(page, net);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(banner(page)).toBeHidden();
    await run(page, net, 130_000);
    expect(net.count(ADV), 'still polling').toBeGreaterThanOrEqual(3);
    await expect(banner(page)).toBeHidden();
  });

  test('polls /api/advisories every 60 s while on (not faster)', async ({ page, net }) => {
    await openAt(page, net);
    expect(net.count(ADV)).toBe(1);
    await run(page, net, 30_000);
    expect(net.count(ADV)).toBe(1);
    await run(page, net, 60_000);
    expect(net.count(ADV)).toBe(2);
    await run(page, net, 60_000);
    expect(net.count(ADV)).toBe(3);
  });

  test('Advisories Off (saved): no banner and no /api/advisories requests', async ({ page, net }) => {
    await seedSettings(page, withExtras({ advisories: false }));
    await openAt(page, net);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await run(page, net, 125_000);
    await expect(banner(page)).toBeHidden();
    expect(net.count(ADV)).toBe(0);
  });

  test('turning Advisories Off in the sheet hides the banner at once and stops polling; On brings it back', async ({ page, net }) => {
    await openAt(page, net);
    await expect(banner(page)).toBeVisible();
    await longPress(page);
    const toggle = page.locator('.extras-toggle[data-extra="advisories"]');
    await expect(toggle.locator('.extra-option[data-on="true"]')).toHaveAttribute('aria-pressed', 'true');
    await toggle.locator('.extra-option[data-on="false"]').click();
    await expect(toggle.locator('.extra-option[data-on="false"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(banner(page)).toBeHidden();
    await expect.poll(async () => (await readLocal(page))?.settings?.extras).toEqual({ ...DEFAULT_EXTRAS, advisories: false });
    const before = net.count(ADV);
    await run(page, net, 125_000); // the sheet auto-closes after 60 s; polling stays off
    expect(net.count(ADV), 'no requests while off').toBe(before);
    await expect(banner(page)).toBeHidden();

    await longPress(page);
    await toggle.locator('.extra-option[data-on="true"]').click();
    await net.settle();
    expect(net.count(ADV), 'switching on polls right away').toBe(before + 1);
    await expect(banner(page)).toBeVisible();
    await expect(bannerText(page)).toHaveText(BSA_TEXT);
  });

  test('two advisories rotate every 15 s with "1/2" → "2/2" → "1/2", and the header height stays put', async ({ page, net }) => {
    await routeAdvisories(page, [advisory('First advisory: Richmond line delays.', { id: 'a' }), advisory('Second advisory: elevator work at 19th St.', { id: 'b' })]);
    // 21:30:00 PST is a multiple of 15 s; make sure we start in an even slot (index 0).
    let iso = '2026-12-07T21:30:00-08:00';
    if (Math.floor(new Date(iso).getTime() / 15_000) % 2 === 1) iso = '2026-12-07T21:30:15-08:00';
    await openAt(page, net, '/', iso);
    await expect(banner(page)).toHaveClass(/is-multi/);
    await expect(bannerText(page)).toHaveText('First advisory: Richmond line delays.');
    await expect(bannerCount(page)).toHaveText('1/2');
    await expect(bannerCount(page)).toBeVisible();
    await run(page, net, 1_000); // let the refit (rAF) run
    const h0 = await page.locator('#header').evaluate((e) => e.offsetHeight);
    await run(page, net, 12_000); // t0 + 14 s: still the first
    await expect(bannerCount(page)).toHaveText('1/2');
    await run(page, net, 2_000); // t0 + 16 s
    await expect(bannerText(page)).toHaveText('Second advisory: elevator work at 19th St.');
    await expect(bannerCount(page)).toHaveText('2/2');
    expect(await page.locator('#header').evaluate((e) => e.offsetHeight), 'no height change on rotation').toBe(h0);
    await run(page, net, 15_000);
    await expect(bannerText(page)).toHaveText('First advisory: Richmond line delays.');
    await expect(bannerCount(page)).toHaveText('1/2');
  });

  test('an advisory for another station is not shown; one naming this station is', async ({ page, net }) => {
    let list = [advisory('Escalator work at Montgomery St.', { station: 'MONT' })];
    await page.route(ADVISORIES_API, (route) => route.fulfill({ json: advisoriesBody(list) }));
    await openAt(page, net); // EMBR
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(banner(page)).toBeHidden();
    list = [advisory('Escalator work at Montgomery St.', { station: 'MONT' }), advisory('Platform 2 elevator closed at Embarcadero.', { station: 'EMBR' })];
    await run(page, net, 60_000);
    await expect(banner(page)).toBeVisible();
    await expect(bannerText(page)).toHaveText('Platform 2 elevator closed at Embarcadero.');
    await expect(bannerCount(page)).toBeHidden(); // only one is relevant here
  });

  test('advisory data 10 min old or more is not shown; it hides when the client-side age reaches 10 min', async ({ page, net }) => {
    let ageSec = 600;
    await page.route(ADVISORIES_API, (route) => route.fulfill({ json: advisoriesBody([advisory('Old news.')], { ageSec }) }));
    await openAt(page, net);
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(banner(page)).toBeHidden();
    ageSec = 594;
    await run(page, net, 60_000); // next poll: 9 min 54 s old
    await expect(banner(page)).toBeVisible();
    await expect(bannerText(page)).toHaveText('Old news.');
    await run(page, net, 7_000); // 9:54 + 7 s client age ≥ 10 min
    await expect(banner(page)).toBeHidden();
  });

  test('advisory failures: last good banner kept for under 10 min, hidden at 10 min, back after recovery', async ({ page, net, consoleGuard }) => {
    consoleGuard.allowLoadFailure(ADV);
    let fail = false;
    await page.route(ADVISORIES_API, (route) => (fail
      ? route.fulfill({ status: 502, json: { error: 'upstream_unavailable' } })
      : route.fulfill({ json: advisoriesBody([advisory('Keep calm.')], { ageSec: 5 }) })));
    await openAt(page, net);
    await expect(bannerText(page)).toHaveText('Keep calm.');
    fail = true;
    await run(page, net, 9 * 60_000);
    await expect(banner(page), 'still within 10 min').toBeVisible();
    await run(page, net, 60_000);
    await expect(banner(page), '10 min without fresh advisories').toBeHidden();
    expect(net.count(ADV), 'kept polling at 60 s through the failures').toBeGreaterThanOrEqual(10);
    // Departures are unaffected.
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    fail = false;
    await run(page, net, 60_000);
    await expect(bannerText(page)).toHaveText('Keep calm.');
  });

  test('not shown in the unknown or waiting views; shown on the empty view', async ({ page, net, consoleGuard }) => {
    consoleGuard.allowLoadFailure('/api/departures/ZZZZ'); // the expected 404 for an unknown station
    await openAt(page, net, '/?station=ZZZZ');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'unknown');
    await expect(banner(page)).toBeHidden();
    await page.goto('/?station=12TH');
    await net.settle();
    await expect(page.locator('body')).toHaveAttribute('data-state', 'empty');
    await expect(banner(page)).toBeVisible();
    consoleGuard.allowLoadFailure('/api/departures/');
    await page.route(API, (route) => route.abort());
    await page.goto('/');
    await net.settle();
    await expect(page.locator('body')).toHaveAttribute('data-state', 'waiting');
    await expect(banner(page)).toBeHidden();
  });

  test('advisory text is rendered as text, never HTML', async ({ page }) => {
    const evil = '<img src=x onerror="window.__xss=1"><b>bold</b>';
    await routeAdvisories(page, [advisory(evil)]);
    await page.goto('/');
    await expect(bannerText(page)).toHaveText(evil);
    expect(await page.locator('#advisory img, #advisory b').count()).toBe(0);
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  });

  test('a long advisory is clamped to 2 lines (ellipsis), never more', async ({ page }) => {
    await routeAdvisories(page, [advisory(LONG_TEXT)]);
    await page.goto('/');
    await expect(bannerText(page)).toHaveText(LONG_TEXT);
    const m = await bannerText(page).evaluate((e) => ({
      h: e.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(e).lineHeight),
      clipped: e.scrollHeight > e.clientHeight + 1,
    }));
    expect(m.h, 'at most 2 lines').toBeLessThanOrEqual(2 * m.lh + 1);
    expect(m.h, 'uses 2 lines').toBeGreaterThan(1.5 * m.lh);
    expect(m.clipped, 'the rest is clipped').toBe(true);
  });
});

// ---------- Delays and cancellations ----------

test.describe('delays and cancellations', () => {
  test('mock EMBR: delayed times turn amber with "+N"; minutes are shown as BART sent them', async ({ page }) => {
    await routeAdvisories(page);
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    const p2 = page.locator('section.platform[data-platform="2"]');
    // Dublin/Pleasanton 3 min, delay 3.
    const dubl = p2.locator('li.row', { has: page.locator('.dest', { hasText: 'Dublin/Pleasanton' }) }).locator('.t1');
    await expect(dubl).toHaveClass(/is-delayed/);
    await expect(dubl.locator('.late')).toHaveText('+3');
    await expect(dubl).toHaveText('3 min+3');
    await expect(dubl).toHaveAttribute('aria-label', '3 min, 3 min late');
    expect(await dubl.evaluate((e) => e.firstChild.textContent)).toBe('3 min');
    // Richmond 15 (delay 12) and 25 (delay 2: the threshold shows).
    const rich = p2.locator('li.row', { has: page.locator('.dest', { hasText: 'Richmond' }) });
    await expect(rich.locator('.t1 .late')).toHaveText('+12');
    await expect(rich.locator('.t2 .late')).toHaveText('+2');
    // Amber = the theme's --warn, on the time and the "+N".
    const c = await dubl.evaluate((e) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--warn)';
      document.body.append(probe);
      const warn = getComputedStyle(probe).color;
      probe.remove();
      return { warn, t: getComputedStyle(e).color, late: getComputedStyle(e.querySelector('.late')).color };
    });
    expect(c.t).toBe(c.warn);
    expect(c.late).toBe(c.warn);
    // On-time trains carry nothing.
    const daly = page.locator('section.platform[data-platform="1"] li.row').first();
    await expect(daly.locator('.t1')).toHaveText('6 min');
    await expect(daly.locator('.t1')).not.toHaveClass(/is-delayed|is-cancelled/);
    await expectNoOverflow(page);
  });

  test('a 1-min delay shows nothing, 2 min shows "+2"; cancelled is struck through and dimmed, no "+N"', async ({ page }) => {
    await routeAdvisories(page);
    const one = { ...dep('Richmond', 'RED', 7), delayMinutes: 1, delayed: true };
    const two = { ...dep('Richmond', 'RED', 22), delayMinutes: 2, delayed: true };
    const ok = dep('Antioch', 'YELLOW', 9);
    const cancelled = { ...dep('Antioch', 'YELLOW', 18), delayMinutes: 5, delayed: true, cancelled: true };
    await page.route(API, (route) => route.fulfill({ json: payload([{ platform: 2, directions: ['North'], departures: [one, ok, cancelled, two] }]) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    const rich = page.locator('li.row', { has: page.locator('.dest', { hasText: 'Richmond' }) });
    await expect(rich.locator('.t1')).toHaveText('7 min');
    await expect(rich.locator('.t1')).not.toHaveClass(/is-delayed/);
    await expect(rich.locator('.t1 .late')).toHaveCount(0);
    await expect(rich.locator('.t2')).toHaveText('22 min+2');
    await expect(rich.locator('.t2')).toHaveAttribute('aria-label', '22 min, 2 min late');
    expect(await page.locator('.late', { hasText: '+1' }).count()).toBe(0);

    const ant = page.locator('li.row', { has: page.locator('.dest', { hasText: 'Antioch' }) });
    const x = ant.locator('.t2');
    await expect(x).toHaveClass(/is-cancelled/);
    await expect(x).not.toHaveClass(/is-delayed/);
    await expect(x).toHaveText('18 min');
    await expect(x.locator('.late')).toHaveCount(0);
    await expect(x).toHaveAttribute('aria-label', '18 min, cancelled');
    const st = await x.evaluate((e) => {
      const ok = e.previousElementSibling;
      const s = getComputedStyle(e);
      return { deco: s.textDecorationLine, color: s.color, okColor: getComputedStyle(ok).color };
    });
    expect(st.deco).toContain('line-through');
    expect(st.color, 'dimmed vs a normal time').not.toBe(st.okColor);
    await expectNoOverflow(page);
  });
});

// ---------- Bike icon ----------

test.describe('bike icon', () => {
  const bikePlatforms = () => {
    const noBikesFirst = { ...dep('Antioch', 'YELLOW', 4), bikes: false };
    return [{ platform: 1, directions: ['South'], departures: [
      dep('Daly City', 'BLUE', 2), dep('Daly City', 'BLUE', 17),
      noBikesFirst, dep('Antioch', 'YELLOW', 19), // first train no bikes → no icon, even though the next allows
      dep('Millbrae', 'RED', 9),
    ] }];
  };

  test('absent by default', async ({ page }) => {
    await page.route(API, (route) => route.fulfill({ json: payload(bikePlatforms()) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('li.row')).toHaveCount(3);
    await expect(page.locator('.bike')).toHaveCount(0);
  });

  test('when on: an icon on rows whose next train allows bikes, labeled, inside the destination', async ({ page }) => {
    await seedSettings(page, withExtras({ bikes: true }));
    await page.route(API, (route) => route.fulfill({ json: payload(bikePlatforms()) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    const row = (d) => page.locator('li.row', { has: page.locator('.dest', { hasText: d }) });
    await expect(row('Daly City').locator('.dest .bike')).toHaveCount(1);
    await expect(row('Millbrae').locator('.dest .bike')).toHaveCount(1);
    await expect(row('Antioch').locator('.bike')).toHaveCount(0);
    // The icon shares a nowrap span with the last word; .dest text is still exactly the name.
    await expect(row('Daly City').locator('.dest .dest-tail .bike')).toHaveCount(1);
    await expect(row('Daly City').locator('.dest-tail')).toHaveText('City');
    const icon = row('Daly City').locator('.bike');
    await expect(icon).toHaveAttribute('role', 'img');
    await expect(icon).toHaveAttribute('aria-label', 'Bikes allowed');
    await expect(icon).toBeVisible();
    await expect(row('Daly City').locator('.dest')).toHaveText('Daly City'); // no text added
  });

  test('switching it on in the sheet shows icons at once and saves it', async ({ page, net }) => {
    await routeAdvisories(page);
    await openAt(page, net);
    await expect(page.locator('.bike')).toHaveCount(0);
    await longPress(page);
    await page.locator('.extras-toggle[data-extra="bikes"] .extra-option[data-on="true"]').click();
    await expect(page.locator('.bike')).toHaveCount(5); // every mock EMBR row's first train allows bikes
    await expect.poll(async () => (await readLocal(page))?.settings?.extras?.bikes).toBe(true);
  });
});

// ---------- Walk time ----------

test.describe('walk time', () => {
  test('stepper: Off, − stays Off, + → 1 min … 30 min max, − → 29 min; saved locally', async ({ page, net }) => {
    await routeAdvisories(page);
    await openAt(page, net);
    await longPress(page);
    const value = page.locator('#settings-walk-value');
    const minus = page.locator('.walk-step[data-step="-1"]');
    const plus = page.locator('.walk-step[data-step="1"]');
    await expect(value).toHaveText('Off');
    await minus.click();
    await expect(value).toHaveText('Off');
    expect(await readLocal(page), 'clamped at 0: nothing changed, nothing saved').toBeNull();
    await plus.click();
    await expect(value).toHaveText('1 min');
    await expect.poll(async () => (await readLocal(page))?.settings?.extras?.walkMin).toBe(1);
    for (let i = 2; i <= 30; i++) await plus.click();
    await expect(value).toHaveText('30 min');
    await plus.click();
    await expect(value).toHaveText('30 min');
    await expect.poll(async () => (await readLocal(page))?.settings?.extras?.walkMin).toBe(30);
    await minus.click();
    await expect(value).toHaveText('29 min');
    await expect.poll(async () => (await readLocal(page))?.settings).toEqual(withExtras({ walkMin: 29 }));
    // No keyboard: the value is an <output>, there is no input in the walk group.
    expect(await page.locator('#settings-walk input').count()).toBe(0);
  });

  test('walk 5: "Leave now" only on rows with a train 5–6 min away (not 4 or 7, not cancelled); minutes unchanged, nothing hidden', async ({ page }) => {
    await seedSettings(page, withExtras({ walkMin: 5 }));
    const cancelled5 = { ...dep('Fremont', 'ORANGE', 5), cancelled: true };
    const departures = [
      dep('Daly City', 'BLUE', 4), dep('Daly City', 'BLUE', 19), // 4 → no
      dep('Millbrae', 'RED', 5), dep('Millbrae', 'RED', 30), // 5 → yes (walk)
      dep('Richmond', 'RED', 6), dep('Richmond', 'RED', 31), // 6 → yes (walk + 1)
      dep('Antioch', 'YELLOW', 7), dep('Antioch', 'YELLOW', 32), // 7 → no
      cancelled5, dep('Fremont', 'ORANGE', 40), // cancelled 5 → no
      dep('Warm Springs', 'ORANGE', 'Leaving'), dep('Warm Springs', 'ORANGE', 20), // Leaving → no
      dep('Dublin/Pleasanton', 'BLUE', 2), dep('Dublin/Pleasanton', 'BLUE', 6), // later train at 6 → yes
    ];
    await page.route(API, (route) => route.fulfill({ json: payload([{ platform: 1, directions: ['South'], departures }]) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('li.row'), 'no row hidden').toHaveCount(7);
    const row = (d) => page.locator('li.row', { has: page.locator('.dest', { hasText: d }) });
    for (const d of ['Millbrae', 'Richmond', 'Dublin/Pleasanton']) {
      await expect(row(d).locator('.leave'), d).toHaveText(/^leave now$/i);
      await expect(row(d).locator('.leave'), d).toBeVisible();
    }
    for (const d of ['Daly City', 'Antioch', 'Fremont', 'Warm Springs']) await expect(row(d).locator('.leave'), d).toHaveCount(0);
    await expect(page.locator('ul.rows, ol.rows, .rows').first()).toHaveClass(/has-leave/);
    // Minutes are BART's, never adjusted.
    await expect(row('Millbrae').locator('.t1')).toHaveText('5 min');
    await expect(row('Richmond').locator('.t1')).toHaveText('6 min');
    await expect(row('Daly City').locator('.t1')).toHaveText('4 min');
    await expect(row('Warm Springs').locator('.t1')).toHaveText('Leaving');
    await expect(row('Fremont').locator('.t1')).toHaveText('5 min');
  });

  test('walk Off (default): no "Leave now" and no extra column', async ({ page }) => {
    await page.route(API, (route) => route.fulfill({ json: payload([{ platform: 1, directions: ['South'], departures: [dep('Millbrae', 'RED', 5), dep('Richmond', 'RED', 1)] }]) }));
    await page.goto('/');
    await expect(page.locator('body')).toHaveAttribute('data-state', 'board');
    await expect(page.locator('.leave')).toHaveCount(0);
    await expect(page.locator('.has-leave')).toHaveCount(0);
  });
});

// ---------- Elevator outages ----------

test.describe('elevator line', () => {
  test('absent by default and makes no /api/elevators request', async ({ page, net }) => {
    await openAt(page, net);
    await run(page, net, 6 * 60_000, 5000);
    await expect(elevator(page)).toBeHidden();
    expect(net.count(ELEV)).toBe(0);
  });

  test('on, mock elev.json (DUBL, MCAR): nothing at EMBR; shown at DUBL (empty view too); polls every 2 min', async ({ page, net }) => {
    await seedSettings(page, withExtras({ elevators: true }));
    await openAt(page, net);
    expect(net.count(ELEV)).toBe(1);
    await expect(elevator(page)).toBeHidden();
    await run(page, net, 115_000, 5000);
    expect(net.count(ELEV), 'not faster than 2 min').toBe(1);
    await run(page, net, 10_000, 5000); // 2 min 5 s
    expect(net.count(ELEV)).toBe(2);
    await run(page, net, 120_000, 5000); // 4 min 5 s
    expect(net.count(ELEV)).toBe(3);
    await page.goto('/?station=DUBL');
    await net.settle();
    await expect(page.locator('body')).toHaveAttribute('data-state', 'empty');
    await expect(elevator(page)).toHaveText('Elevator out of service: Station');
  });

  test('on, outage routed for EMBR: one line in the footer above the status; two → plural with " · "', async ({ page, net }) => {
    await seedSettings(page, withExtras({ elevators: true }));
    let outages = [{ station: 'EMBR', text: 'Street to Concourse' }, { station: 'MONT', text: 'Station' }];
    await page.route(ELEVATORS_API, (route) => route.fulfill({ json: elevatorsBody(outages) }));
    await openAt(page, net);
    await expect(elevator(page)).toBeVisible();
    await expect(elevator(page)).toHaveText('Elevator out of service: Street to Concourse');
    expect(await page.locator('#foot > #elevator + #status, #foot #elevator ~ #status').count()).toBe(1);
    outages = [{ station: 'EMBR', text: 'Street to Concourse' }, { station: 'EMBR', text: 'Platform 2 - Richmond/Antioch' }];
    await run(page, net, 5 * 60_000 + 1000, 5000);
    await expect(elevator(page)).toHaveText('Elevators out of service: Street to Concourse · Platform 2 - Richmond/Antioch');
    outages = [{ station: 'MONT', text: 'Station' }];
    await run(page, net, 5 * 60_000 + 1000, 5000);
    await expect(elevator(page), 'another station only: hidden').toBeHidden();
  });

  test('turning it on in the sheet requests at once; off hides the line and stops requests', async ({ page, net }) => {
    await routeElevators(page, [{ station: 'EMBR', text: 'Street to Concourse' }]);
    await openAt(page, net);
    await longPress(page);
    const toggle = page.locator('.extras-toggle[data-extra="elevators"]');
    await toggle.locator('.extra-option[data-on="true"]').click();
    await net.settle();
    expect(net.count(ELEV)).toBe(1);
    await expect(elevator(page)).toHaveText('Elevator out of service: Street to Concourse');
    await toggle.locator('.extra-option[data-on="false"]').click();
    await expect(elevator(page)).toBeHidden();
    await run(page, net, 6 * 60_000, 5000);
    expect(net.count(ELEV)).toBe(1);
  });
});

// ---------- Stale notices (server's last good copy) ----------

test.describe('stale notices', () => {
  // Fixed times (the route handler runs on the real clock; the page runs on the fake one).
  const UPDATED = '2026-12-07T21:29:00-08:00'; // 9:29 PM Pacific
  const SERVER = '2026-12-07T21:30:00-08:00';
  const body = (key, list, stale) => ({ [key]: list, updatedAt: new Date(UPDATED).toISOString(), serverTime: new Date(SERVER).toISOString(), stale });

  test('advisories stale: true → "· as of 9:29 PM" between the text and the count; fresh → hidden', async ({ page, net }) => {
    let stale = true;
    await page.route(ADVISORIES_API, (route) => route.fulfill({ json: body('advisories', [advisory('Single tracking near Fruitvale.')], stale) }));
    await openAt(page, net);
    const asof = page.locator('#advisory-asof');
    await expect(bannerText(page)).toHaveText('Single tracking near Fruitvale.');
    await expect(asof).toBeVisible();
    await expect(asof).toHaveText('· as of 9:29 PM');
    expect(await page.locator('#advisory > *').evaluateAll((els) => els.map((e) => e.id)))
      .toEqual(['advisory-text', 'advisory-asof', 'advisory-count']);
    stale = false;
    await run(page, net, 60_000);
    await expect(banner(page)).toBeVisible();
    await expect(asof).toBeHidden();
  });

  test('advisories fresh from the start: no as-of mark', async ({ page, net }) => {
    await page.route(ADVISORIES_API, (route) => route.fulfill({ json: body('advisories', [advisory('Fresh advisory.')], false) }));
    await openAt(page, net);
    await expect(bannerText(page)).toHaveText('Fresh advisory.');
    await expect(page.locator('#advisory-asof')).toBeHidden();
  });

  test('stale advisory still hides at 10 min old (rule unchanged)', async ({ page, net, consoleGuard }) => {
    consoleGuard.allowLoadFailure(ADV);
    let fail = false;
    await page.route(ADVISORIES_API, (route) => (fail
      ? route.fulfill({ status: 502, json: { error: 'upstream_unavailable' } })
      : route.fulfill({ json: body('advisories', [advisory('Stale one.')], true) })));
    await openAt(page, net); // 60 s old at load
    await expect(page.locator('#advisory-asof')).toBeVisible();
    fail = true;
    await run(page, net, 8 * 60_000 + 50_000); // 9:50 old
    await expect(banner(page)).toBeVisible();
    await run(page, net, 15_000); // 10:05 old
    await expect(banner(page)).toBeHidden();
  });

  test('elevators stale: true with an outage here → span.asof " · as of 9:29 PM"; fresh → no span', async ({ page, net }) => {
    await seedSettings(page, withExtras({ elevators: true }));
    let stale = true;
    await page.route(ELEVATORS_API, (route) => route.fulfill({ json: body('outages', [{ station: 'EMBR', text: 'Street to Concourse' }], stale) }));
    await openAt(page, net);
    await expect(elevator(page)).toBeVisible();
    await expect(elevator(page).locator('span.asof')).toHaveText(/^\s*· as of 9:29 PM$/);
    await expect(elevator(page)).toHaveText(/^Elevator out of service: Street to Concourse\s*· as of 9:29 PM$/);
    stale = false;
    await run(page, net, 2 * 60_000 + 5000, 5000);
    await expect(elevator(page)).toHaveText('Elevator out of service: Street to Concourse');
    await expect(elevator(page).locator('span.asof')).toHaveCount(0);
  });

  test('elevators stale with no outage at this station: nothing shown', async ({ page, net }) => {
    await seedSettings(page, withExtras({ elevators: true }));
    await page.route(ELEVATORS_API, (route) => route.fulfill({ json: body('outages', [{ station: 'MONT', text: 'Station' }], true) }));
    await openAt(page, net);
    await expect(elevator(page)).toBeHidden();
  });
});

// ---------- Fit with the banner and extras ----------

test.describe('fit with the banner', () => {
  test('mock EMBR with the mock banner: no clipping, no overlap, fonts at the floor or above', async ({ page }, info) => {
    await page.goto('/');
    await expect(banner(page)).toBeVisible();
    await expectFitsEventually(page);
    await expectFontFloor(page, info);
  });

  test('stress board + long 2-line advisory + all extras on (bikes, walk 5, EMBR elevator outage): fits', async ({ page }, info) => {
    await seedSettings(page, withExtras({ bikes: true, walkMin: 5, elevators: true }));
    await routeAdvisories(page, [advisory(LONG_TEXT)]);
    await routeElevators(page, [{ station: 'EMBR', text: 'Street to Concourse' }]);
    // The stub is served for the requested station (EMBR, the default); matching uses that abbr.
    await page.route(API, (route) => route.fulfill({ json: payload(stressPlatforms(), { abbr: 'EMBR', name: 'Embarcadero' }) }));
    await page.goto('/');
    await expect(banner(page)).toBeVisible();
    await expect(elevator(page)).toBeVisible();
    await expect(page.locator('.leave').first()).toBeVisible();
    await expect(page.locator('.bike').first()).toBeVisible();
    await expectFitsEventually(page);
    await expect(page.locator('section.platform')).toHaveCount(4);
    info.annotations.push({ type: 'trimmed with banner + extras', description: await page.locator('#board').getAttribute('data-trimmed') });
    await expectFontFloor(page, info);
  });

  // Walk time alone (no banner, no bikes): turning it on must not break names or hide trains.
  test('walk 5 on the stress board (no banner): names stay within 2 lines, never broken mid-word, nothing trimmed', async ({ page }, info) => {
    await seedSettings(page, withExtras({ walkMin: 5 }));
    await routeAdvisories(page);
    await page.route(API, (route) => route.fulfill({ json: payload(stressPlatforms()) }));
    await page.goto('/');
    await expect(page.locator('.leave')).toHaveCount(2); // SFO/Millbrae 5, Antioch 6
    await expectFitsEventually(page);
    await expect(page.locator('#board')).toHaveAttribute('data-trimmed', '0');
    await expect(page.locator('li.row')).toHaveCount(16);
    await expectFontFloor(page, info);
  });

  // Seven single-line rows on one platform: the height binds, so the scale search runs against the
  // banner-shortened board. Strict: nothing may stick out of #board, not even 1 px.
  test('one platform, 7 rows, with the mock banner: the last row is not clipped', async ({ page }) => {
    const departures = ['Warm Springs', 'Dublin/Pleasanton', 'Daly City', 'Fremont', 'Millbrae', 'Richmond', 'Antioch']
      .flatMap((d, i) => [dep(d, 'ORANGE', i + 2), dep(d, 'ORANGE', i + 20)]);
    await page.route(API, (route) => route.fulfill({ json: payload([{ platform: 1, directions: ['South'], departures }]) }));
    await page.goto('/');
    await expect(banner(page)).toBeVisible();
    await expect(page.locator('li.row')).toHaveCount(7);
    await expectFitsEventually(page);
  });

  test('overloaded board + long advisory: trims to fit, every platform kept, no overlap', async ({ page }) => {
    await routeAdvisories(page, [advisory(LONG_TEXT)]);
    await page.route(API, (route) => route.fulfill({ json: payload(overloadPlatforms()) }));
    await page.goto('/');
    await expect(banner(page)).toBeVisible();
    await expectFitsEventually(page);
    await expect(page.locator('section.platform')).toHaveCount(4);
    const trimmed = Number(await page.locator('#board').getAttribute('data-trimmed'));
    await expect(page.locator('li.row')).toHaveCount(36 - trimmed);
  });

  test('the banner appearing and disappearing (no new departures) refits the board both ways', async ({ page, net }) => {
    let list = [];
    await page.route(ADVISORIES_API, (route) => route.fulfill({ json: advisoriesBody(list) }));
    await page.route(API, (route) => route.fulfill({ json: payload(overloadPlatforms()) })); // at the floor: trims
    await openAt(page, net);
    await run(page, net, 1000);
    const trimmed = async () => Number(await page.locator('#board').getAttribute('data-trimmed'));
    const t0 = await trimmed();
    await expectNoOverflow(page);
    list = [advisory(LONG_TEXT)];
    await run(page, net, 60_000);
    await expect(banner(page)).toBeVisible();
    await expectNoOverflow(page);
    await expectStacked(page);
    expect(await trimmed(), 'more rows trimmed with the banner').toBeGreaterThan(t0);
    list = [];
    await run(page, net, 60_000);
    await expect(banner(page)).toBeHidden();
    await expectNoOverflow(page);
    expect(await trimmed(), 'back to the same rows without it').toBe(t0);
  });
});
