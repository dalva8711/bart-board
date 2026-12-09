// Board page: settings, polling loop, rendering, fit-to-screen, clock and footer, plus the
// Phase 6 extras (advisory banner, elevator line, delay styling, bike icon, "Leave now").
// All API text goes through textContent; line colors only through safeColor (in buildRows).
import { buildRows, filterPlatforms, formatTime, dataAgeMs, freshness, formatAge, formatClock, NODATA_MS } from './model.js';
import { DEFAULT_EXTRAS, delayLabel, leaveNow, relevantAdvisories, advisoryIndex, stationOutages, asOfSuffix } from './extras.js';
import { DEFAULTS, parseUrlOverrides, loadLocal, saveLocal, effective, validate } from './settings.js';
import { initPanel } from './panel.js';
import { resolveTheme, FALLBACK_COORDS } from './theme.js';
import { backoffDelay, isNightlyReloadDue, pixelShift, PIXEL_STEP_MS, HEALTH_MS, HEALTH_TIMEOUT_MS } from './kiosk.js';

const POLL_MS = 15_000;
const FETCH_TIMEOUT_MS = 12_000;
const TICK_MS = 1_000;
const STATION_RE = /^[A-Z0-9]{4}$/;

const $ = (id) => document.getElementById(id);
const els = {
  body: document.body,
  name: $('station-name'),
  clock: $('clock'),
  header: $('header'),
  board: $('board'),
  message: $('message'),
  status: $('status'),
  foot: $('foot'),
  advisory: $('advisory'),
  advisoryText: $('advisory-text'),
  advisoryCount: $('advisory-count'),
  advisoryAsOf: $('advisory-asof'),
  elevator: $('elevator'),
};

// ---------- Settings ----------
// defaults < saved (localStorage, this device only) < URL overrides (this load only).
// See docs/phases/PHASE-3.md, "Client: where settings come from".

function getStorage() {
  try {
    return window.localStorage;
  } catch {
    return null; // storage disabled: the board works from defaults
  }
}
const storage = getStorage();

let overrides = parseUrlOverrides(location.search);
let local = loadLocal(storage); // { settings } | null
let settings = effective(local?.settings ?? null, overrides);

const state = {
  station: settings.station,
  generation: 0, // bumped on every station switch; late responses for older ones are ignored
  controller: null, // AbortController of the request in flight; a station switch aborts it
  payload: null, // last good response
  receivedAt: 0, // client clock when it arrived
  outcome: null, // 'ok' | 'offline' (our server unreachable) | 'upstream' (server up, BART not)
  failure: null, // for the waiting state: 'upstream' | 'offline'
  stopped: false,
  inFlight: false,
  pollDue: false,
  timer: 0,
  lastStart: -Infinity, // client clock when the last request started
  offlineAttempts: 0, // consecutive 'offline' results; drives the reconnect backoff
  view: 'loading',
  renderedPayload: null,
};

// ---------- Polling ----------

// The next poll is armed when a request starts, so the cadence is a steady 15 s regardless of
// latency. Requests never overlap: the 12 s timeout ends a request before the next one is due,
// and if one is somehow still running, the due poll runs right after it finishes.
// A station switch aborts the request in flight and bumps state.generation; a request that
// started for an older generation changes nothing when it finishes (the abort is not a failure).
// While our server is unreachable ('offline') the next poll follows backoffDelay instead
// (2 s … 60 s); any other result goes back to the steady 15 s. 'upstream' keeps 15 s.
async function poll() {
  if (state.stopped) return;
  if (state.inFlight) {
    state.pollDue = true;
    return;
  }
  const gen = state.generation;
  state.inFlight = true;
  state.lastStart = Date.now();
  clearTimeout(state.timer);
  state.timer = setTimeout(poll, POLL_MS);
  const controller = new AbortController();
  state.controller = controller;
  const result = await fetchDepartures(state.station, controller);
  if (gen !== state.generation) return; // switched meanwhile: switchStation already reset the flags
  state.controller = null;
  state.inFlight = false;
  const wasOffline = state.offlineAttempts > 0;
  if (result.kind === 'offline') {
    clearTimeout(state.timer);
    state.timer = setTimeout(poll, backoffDelay(state.offlineAttempts));
    state.offlineAttempts++;
  } else {
    state.offlineAttempts = 0;
    if (wasOffline) checkHealth(); // reachable again: maybe a deploy restarted the server
  }
  if (result.kind === 'ok') {
    state.payload = result.payload;
    state.receivedAt = Date.now();
    state.outcome = 'ok';
    state.failure = null;
  } else if (result.kind === 'unknown') {
    stop();
  } else {
    onFailure(result.kind);
  }
  update();
  if (state.pollDue && !state.stopped) {
    state.pollDue = false;
    poll();
  }
}

/**
 * Aborts `controller` with a TimeoutError after `ms`; returns the cancel function. A plain timer
 * on the request's own controller (not AbortSignal.timeout/any): under load WebKit could lose a
 * combined signal, so a hung request never ended and polling stopped for good.
 */
function armTimeout(controller, ms) {
  const t = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), ms);
  return () => clearTimeout(t);
}

/**
 * The timeout stays armed while the body is read. `controller` is also aborted by a station
 * switch; the caller's generation check makes that result a no-op.
 * @returns {Promise<{ kind: 'ok', payload: object } | { kind: 'offline'|'upstream'|'unknown' }>}
 */
async function fetchDepartures(station, controller) {
  const cancelTimeout = armTimeout(controller, FETCH_TIMEOUT_MS);
  try {
    return await readDepartures(station, controller.signal);
  } finally {
    cancelTimeout();
  }
}

async function readDepartures(station, signal) {
  let res;
  try {
    res = await fetch(`/api/departures/${encodeURIComponent(station)}`, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal,
    });
  } catch {
    return { kind: 'offline' };
  }
  if (res.status === 404) {
    let body = null;
    try {
      body = await res.json();
    } catch (err) {
      if (isAbort(err)) return { kind: 'offline' };
    }
    return { kind: body?.error === 'unknown_station' ? 'unknown' : 'upstream' };
  }
  if (!res.ok) return { kind: 'upstream' };
  let payload;
  try {
    payload = await res.json();
  } catch (err) {
    // A timeout while reading the body means our server stopped answering.
    return { kind: isAbort(err) ? 'offline' : 'upstream' };
  }
  if (!payload || !Array.isArray(payload.platforms)) return { kind: 'upstream' };
  return { kind: 'ok', payload };
}

const isAbort = (err) => err?.name === 'AbortError' || err?.name === 'TimeoutError';

function onFailure(kind) {
  state.outcome = kind;
  state.failure = kind;
}

function stop() {
  state.stopped = true;
  clearTimeout(state.timer);
}

/** Shows `abbr` from scratch: loading state, immediate poll. Also leaves the unknown state. */
function switchStation(abbr) {
  state.generation++;
  clearTimeout(state.timer);
  state.controller?.abort(); // the old poll sees a newer generation and does nothing
  state.controller = null;
  Object.assign(state, {
    station: abbr,
    payload: null,
    receivedAt: 0,
    outcome: null,
    failure: null,
    stopped: false,
    inFlight: false,
    pollDue: false,
    lastStart: -Infinity,
    offlineAttempts: 0,
    renderedPayload: null,
  });
  fullRows = null;
  els.board.replaceChildren();
  els.name.textContent = '';
  els.status.textContent = '';
  if (!STATION_RE.test(abbr)) {
    stop();
    update();
    return;
  }
  update();
  poll();
}

// Coming back into view: poll now if a poll is overdue or our server was unreachable;
// otherwise keep the timer.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || state.inFlight || state.stopped) return;
  if (state.outcome === 'offline' || Date.now() - state.lastStart >= POLL_MS) poll();
});

// The network came back: retry right away instead of waiting out the backoff.
window.addEventListener('online', () => {
  if (state.inFlight || state.stopped || state.outcome !== 'offline') return;
  poll();
});

// ---------- Extras feeds: advisories and elevator outages ----------
// Polled only while enabled in settings (and right away when switched on). A failure is silent
// and keeps the last good data; data whose age (dataAgeMs) reaches NODATA_MS is not shown.
// See docs/phases/PHASE-6.md.

const ADVISORY_POLL_MS = 60_000;
// 2 min, not 5: the server caches elevators for 5 min, so data can be up to 5 + 2 = 7 min old
// before the next poll, which leaves room for one failed poll under the 10 min hide rule.
const ELEVATOR_POLL_MS = 2 * 60_000;

function createFeed({ url, intervalMs, accept }) {
  const f = { enabled: false, data: null, receivedAt: 0, timer: 0, controller: null, gen: 0, lastStart: -Infinity };

  async function run() {
    if (!f.enabled) return;
    clearTimeout(f.timer);
    f.timer = setTimeout(run, intervalMs);
    if (f.controller) return; // one request at a time
    const gen = f.gen;
    const controller = new AbortController();
    f.controller = controller;
    f.lastStart = Date.now();
    const cancelTimeout = armTimeout(controller, FETCH_TIMEOUT_MS);
    let changed = false;
    try {
      const res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' }, signal: controller.signal });
      if (res.ok) {
        const body = await res.json();
        if (gen === f.gen && accept(body)) {
          f.data = body;
          f.receivedAt = Date.now();
          changed = true;
        }
      }
    } catch {
      // offline, timeout, 502 or bad JSON: keep the last good data
    } finally {
      cancelTimeout();
      if (f.controller === controller) f.controller = null;
    }
    if (changed) renderNotices(state.view);
  }

  return {
    setEnabled(on) {
      if (on === f.enabled) return;
      f.enabled = on;
      f.gen++;
      clearTimeout(f.timer);
      f.controller?.abort();
      f.controller = null;
      f.data = null;
      f.receivedAt = 0;
      if (on) run();
    },
    /** Polls now if the page was hidden past a due poll. */
    resume() {
      if (f.enabled && !f.controller && Date.now() - f.lastStart >= intervalMs) run();
    },
    /** The last good body, or null if off, never loaded, or 10 min old or more. */
    current() {
      if (!f.enabled || !f.data) return null;
      return dataAgeMs(f.data, f.receivedAt, Date.now()) < NODATA_MS ? f.data : null;
    },
  };
}

const advisoryFeed = createFeed({
  url: '/api/advisories',
  intervalMs: ADVISORY_POLL_MS,
  accept: (b) => Array.isArray(b?.advisories),
});
const elevatorFeed = createFeed({
  url: '/api/elevators',
  intervalMs: ELEVATOR_POLL_MS,
  accept: (b) => Array.isArray(b?.outages),
});

const extrasOf = () => settings.extras ?? DEFAULT_EXTRAS;

function syncFeeds() {
  advisoryFeed.setEnabled(extrasOf().advisories === true);
  elevatorFeed.setEnabled(extrasOf().elevators === true);
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  advisoryFeed.resume();
  elevatorFeed.resume();
});

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function setHidden(node, hidden) {
  if (node.hidden !== hidden) node.hidden = hidden;
}

/**
 * Advisory banner (header) and elevator line (above the footer), only in the board and empty
 * views. A height change of either triggers a refit through the ResizeObservers below.
 */
function renderNotices(view) {
  const before = noticeKey();
  paintNotices(view);
  // Refit in the same task when the banner/line changed, so rows never overflow for a frame.
  // (The ResizeObservers stay as a safety net; the height check below makes them no-ops.)
  if (state.view === 'board' && noticeKey() !== before && fullRows &&
      (Math.abs(els.header.offsetHeight - fittedHeaderHeight) > 0.5 ||
       Math.abs(els.foot.offsetHeight - fittedFootHeight) > 0.5)) {
    cancelAnimationFrame(resizeFrame);
    draw();
  }
}

const noticeKey = () => `${els.advisory.hidden}|${els.advisoryText.textContent}|${els.advisoryCount.textContent}|` +
  `${els.advisoryAsOf.textContent}|` +
  `${els.elevator.hidden}|${els.elevator.textContent}`;

function paintNotices(view) {
  const shown = view === 'board' || view === 'empty';

  // A `stale: true` response (BART not answering, server's last good copy) stays shown, marked
  // "· as of 9:41 PM"; the 10 min hide rule still applies (feed.current()).
  const adv = shown ? advisoryFeed.current() : null;
  const list = relevantAdvisories(adv?.advisories, state.station);
  if (list.length === 0) {
    setHidden(els.advisory, true);
  } else {
    const i = advisoryIndex(list.length, Date.now());
    setText(els.advisoryText, list[i].text.trim());
    setText(els.advisoryCount, list.length > 1 ? `${i + 1}/${list.length}` : '');
    setHidden(els.advisoryCount, list.length <= 1);
    const asOf = asOfSuffix(adv).trim();
    setText(els.advisoryAsOf, asOf);
    setHidden(els.advisoryAsOf, asOf === '');
    els.advisory.classList.toggle('is-multi', list.length > 1);
    setHidden(els.advisory, false);
  }

  const elev = shown ? elevatorFeed.current() : null;
  const outages = stationOutages(elev?.outages, state.station);
  if (outages.length === 0) {
    setHidden(els.elevator, true);
  } else {
    const label = outages.length > 1 ? 'Elevators out of service' : 'Elevator out of service';
    const text = `${label}: ${outages.join(' · ')}`;
    const asOf = asOfSuffix(elev);
    if (els.elevator.textContent !== text + asOf) {
      els.elevator.replaceChildren(text);
      if (asOf) els.elevator.append(el('span', 'asof', asOf));
    }
    setHidden(els.elevator, false);
  }
}

// ---------- Theme ----------
// Resolved on every tick, on settings changes, on prefers-color-scheme changes and when the
// page becomes visible. See docs/phases/PHASE-4.md, "Applying it (DOM)".

const THEME_LAST_KEY = 'bartBoard.theme.last';
const THEME_FADE_MS = 700;
const media = (q) => {
  try {
    return window.matchMedia?.(q) ?? null;
  } catch {
    return null;
  }
};
const darkQuery = media('(prefers-color-scheme: dark)');
const reducedMotion = media('(prefers-reduced-motion: reduce)');
const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]');

const themeState = {
  applied: null, // { theme, night } last put on <html>; null before the first apply
  result: null, // last resolveTheme() result, for the sheet's status line
  coords: null, // last station coordinates seen in a payload
  fadeTimer: 0,
  stored: readLastTheme(), // what bartBoard.theme.last holds, to write only on change
};

function readLastTheme() {
  try {
    const v = JSON.parse(storage?.getItem(THEME_LAST_KEY) ?? 'null');
    return v && typeof v === 'object' ? `${v.theme}|${v.night === true}|${v.until ?? null}` : null;
  } catch {
    return null;
  }
}

function stationCoords() {
  const st = state.payload?.station;
  if (Number.isFinite(st?.lat) && Number.isFinite(st?.lon)) themeState.coords = { lat: st.lat, lon: st.lon };
  return themeState.coords ?? FALLBACK_COORDS;
}

/** Resolves and applies the theme. Never throws: a theme problem must not break the board. */
function applyTheme() {
  try {
    const r = resolveTheme({
      theme: settings.theme,
      now: new Date(),
      coords: stationCoords(),
      systemDark: darkQuery?.matches === true,
    });
    themeState.result = r;
    saveLastTheme(r);
    const prev = themeState.applied;
    if (prev && prev.theme === r.theme && prev.night === r.night) return;

    const root = document.documentElement;
    if (prev && !reducedMotion?.matches) {
      root.dataset.themeFading = '';
      clearTimeout(themeState.fadeTimer);
      themeState.fadeTimer = setTimeout(() => delete root.dataset.themeFading, THEME_FADE_MS);
    }
    root.dataset.theme = r.theme;
    if (r.night) root.dataset.night = '';
    else delete root.dataset.night;
    colorSchemeMeta?.setAttribute('content', r.theme);
    themeState.applied = { theme: r.theme, night: r.night };
  } catch {
    // keep whatever theme is showing
  }
}

/**
 * Stores { theme, night, until } for theme-boot.js, only when it changed. `until` is when this
 * result flips (sun/schedule), so a reload after that instant paints the other theme first.
 */
function saveLastTheme(r) {
  const until = r.nextChange ? r.nextChange.toISOString() : null;
  const key = `${r.theme}|${r.night}|${until}`;
  if (key === themeState.stored) return;
  try {
    storage?.setItem(THEME_LAST_KEY, JSON.stringify({ theme: r.theme, night: r.night, until }));
    themeState.stored = key;
  } catch {
    // storage full or disabled: only the no-flash boot is lost
  }
}

darkQuery?.addEventListener?.('change', () => applyTheme());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') applyTheme();
});

// ---------- View ----------

function setView(view) {
  renderNotices(view); // before the board is drawn, so the fit measures the final header/footer
  if (state.view === view) return;
  state.view = view;
  els.body.dataset.state = view;
}

function update() {
  els.clock.textContent = formatClock(new Date());
  applyTheme();

  panel?.refresh();

  if (state.stopped) {
    els.message.textContent = `Unknown station "${state.station}"`;
    els.name.textContent = '';
    setView('unknown');
    return;
  }

  const p = state.payload;
  if (!p) {
    if (state.failure === 'offline') {
      els.message.textContent = 'Can’t reach the board server';
      setView('waiting');
    } else if (state.failure === 'upstream') {
      els.message.textContent = 'Waiting for BART…';
      setView('waiting');
    } else {
      els.message.textContent = 'Loading departures…';
      setView('loading');
    }
    return;
  }

  els.name.textContent = typeof p.station?.name === 'string' ? p.station.name : state.station;

  const ageMs = dataAgeMs(p, state.receivedAt, Date.now());
  const f = freshness({
    ageMs,
    stale: p.stale === true || state.outcome === 'upstream',
    reachable: state.outcome !== 'offline',
  });
  const lastUpdate = formatClock(new Date(p.updatedAt));

  // Footer
  let text;
  if (f.level === 'offline') text = `Offline · last update ${lastUpdate}`;
  else if (p.stale === true || state.outcome === 'upstream') text = `Updated ${formatAge(ageMs)} ago · BART not responding`;
  else text = `Updated ${formatAge(ageMs)} ago`;
  if (els.status.textContent !== text) els.status.textContent = text;
  els.status.dataset.freshness = f.level;

  const rows = buildRows(filterPlatforms(p.platforms, settings), settings.timesPerRow);
  if (f.noData) {
    els.message.textContent = `No live data · last update ${lastUpdate}`;
    setView('nodata');
  } else if (rows.length === 0) {
    els.message.textContent = `No scheduled departures${filterHint(settings)}`;
    setView('empty');
  } else {
    const wasHidden = state.view !== 'board';
    els.message.textContent = '';
    setView('board');
    if (wasHidden || state.renderedPayload !== p) renderBoard(rows, p);
  }
  els.board.classList.toggle('is-dim', f.dim);
}

/** " · Platform 2 only", " · Northbound only", or "" with no filter. */
function filterHint({ platform, direction }) {
  const parts = [];
  if (platform != null) parts.push(`Platform ${platform}`);
  if (direction) parts.push(`${direction}bound`);
  return parts.length ? ` · ${parts.join(' · ')} only` : '';
}

// ---------- Board rendering ----------

let fullRows = null;

function renderBoard(rows, payload) {
  state.renderedPayload = payload;
  fullRows = rows;
  draw();
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Destination text with a line-break opportunity after each "/" (DOM nodes, never innerHTML).
 * With `bike`, the last word and the icon share a nowrap span (.dest-tail), so the icon never
 * wraps onto a line by itself (WebKit ignores a word joiner before an inline SVG).
 */
function destination(name, bike = false) {
  const span = el('span', 'dest');
  const parts = name.split('/');
  parts.forEach((part, i) => {
    if (i < parts.length - 1) {
      span.append(`${part}/`, document.createElement('wbr'));
    } else if (!bike) {
      span.append(part);
    } else {
      const cut = part.lastIndexOf(' ') + 1;
      if (cut > 0) span.append(part.slice(0, cut));
      const tail = el('span', 'dest-tail', part.slice(cut));
      tail.append(bikeIcon());
      span.append(tail);
    }
  });
  return span;
}

/**
 * One time cell. BART's minutes are shown as-is; a delay of 2+ min adds "+N" (amber), a
 * cancelled train is struck through and dimmed. The label reads e.g. "6 min, 4 min late".
 */
function timeCell(t, i) {
  const text = formatTime(t);
  const span = el('span', `t t${i + 1}`, text);
  const late = delayLabel(t);
  if (t.cancelled) {
    span.classList.add('is-cancelled');
    span.setAttribute('aria-label', `${text}, cancelled`);
  } else if (late) {
    span.classList.add('is-delayed');
    span.append(el('span', 'late', late));
    span.setAttribute('aria-label', `${text}, ${late.slice(1)} min late`);
  }
  return span;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** A small bicycle glyph in currentColor. */
function bikeIcon() {
  const span = el('span', 'bike');
  span.setAttribute('role', 'img');
  span.setAttribute('aria-label', 'Bikes allowed');
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  const shapes = [
    ['circle', { cx: '5.5', cy: '16.5', r: '3.5' }],
    ['circle', { cx: '18.5', cy: '16.5', r: '3.5' }],
    ['path', { d: 'M5.5 16.5 9.5 8.5h6.5l2.5 8M9.5 8.5l3 8h-7M12.5 16.5l3.5-8M8 6h3.5M16 8.5l-.8-2.5h2.3' }],
  ];
  for (const [tag, attrs] of shapes) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.append(node);
  }
  span.append(svg);
  return span;
}

function draw() {
  if (!fullRows) return;
  // Work on copies so trimming never touches the model.
  const platforms = fullRows.map((p) => ({ ...p, rows: [...p.rows], items: [] }));
  const extras = extrasOf();
  const frag = document.createDocumentFragment();

  for (const p of platforms) {
    const section = el('section', 'platform');
    const headingId = `platform-${p.platform}`;
    section.setAttribute('aria-labelledby', headingId);
    section.dataset.platform = String(p.platform);
    const heading = el('h2', null, [`Platform ${p.platform}`, ...p.directions].join(' · '));
    heading.id = headingId;
    section.append(heading);

    const list = el('ol', 'rows');
    for (const r of p.rows) {
      const li = el('li', 'row');
      const bar = el('span', 'bar');
      bar.setAttribute('aria-hidden', 'true');
      if (r.color) bar.style.setProperty('--line', r.color);
      li.append(bar, destination(r.destination, extras.bikes && r.bikes));
      r.times.forEach((t, i) => li.append(timeCell(t, i)));
      if (r.cars != null) li.append(el('span', 'cars', `${r.cars} car`));
      if (leaveNow(r, extras.walkMin)) {
        // Takes the cars cell (the hidden car count keeps its width), so no width is added.
        li.classList.add('is-leave');
        li.append(el('span', 'leave', 'Leave now'));
        list.classList.add('has-leave');
      }
      list.append(li);
      p.items.push(li);
    }
    section.append(list);
    frag.append(section);
    p.section = section;
  }

  els.board.dataset.layout = platforms.length >= 3 ? 'columns' : 'stack';
  els.board.replaceChildren(frag);
  fit(platforms);
}

// Type scale bounds, in vw (see .platform in styles.css). The floor is ≈ 24 px destination
// text at 1180 wide; the ceiling keeps quiet stations from going absurdly large.
const SCALE_MIN = 2.04;
const SCALE_MAX = 5.2;
const SCALE_STEPS = 7; // binary search: ~0.02vw precision, at most 9 layouts per pass
const MAX_DEST_LINES = 2;

// --scale goes on #app so the station name (header) follows the board's type scale too;
// it is also mirrored on #board, where tests and the row styles look for it.
const app = document.getElementById('app');
function setScale(scale) {
  const v = scale.toFixed(3);
  app.style.setProperty('--scale', v);
  els.board.style.setProperty('--scale', v);
}

/**
 * The board's content is no taller than its grid area. Exact to a sub-pixel: scrollHeight is
 * rounded, and with a fractional board height (e.g. under the advisory banner) the last row
 * could stick out by up to 1 px, so the sections' real bottoms are compared too.
 */
const FIT_EPSILON_PX = 0.05;
function fitsVertically() {
  const b = els.board;
  if (b.scrollHeight > b.clientHeight + 1) return false;
  const bottom = b.getBoundingClientRect().bottom;
  for (const section of b.children) {
    if (section.getBoundingClientRect().bottom > bottom + FIT_EPSILON_PX) return false;
  }
  return true;
}

/** Lines a destination occupies. */
function lineCount(dest, lineHeight) {
  return Math.round(dest.offsetHeight / lineHeight);
}

function destLineHeight(dests) {
  const lh = dests.length ? parseFloat(getComputedStyle(dests[0]).lineHeight) : NaN;
  return Number.isFinite(lh) && lh > 0 ? lh : null;
}

/**
 * Every row fits its column and every destination is within its line limit: 1 line, or
 * MAX_DEST_LINES for names in `wrappable` (those too wide for one line even at the floor).
 */
function fitsHorizontally(wrappable) {
  for (const list of els.board.querySelectorAll('.rows')) {
    if (list.scrollWidth > list.clientWidth) return false;
  }
  const dests = els.board.querySelectorAll('.dest');
  for (const d of dests) {
    if (d.scrollWidth > d.clientWidth + 0.5) return false; // a word wider than its column
  }
  const lineHeight = destLineHeight(dests);
  if (!lineHeight) return true;
  for (const d of dests) {
    if (lineCount(d, lineHeight) > (wrappable.has(d) ? MAX_DEST_LINES : 1)) return false;
  }
  return true;
}

const fitsWith = (wrappable) => () => fitsVertically() && fitsHorizontally(wrappable);

/** Largest scale in [SCALE_MIN, SCALE_MAX] where `fits()` holds; leaves it set. False if even the floor fails. */
function searchScale(fits) {
  setScale(SCALE_MAX);
  if (fits()) return true;
  setScale(SCALE_MIN);
  if (!fits()) return false;
  let lo = SCALE_MIN; // fits
  let hi = SCALE_MAX; // doesn't
  for (let i = 0; i < SCALE_STEPS; i++) {
    const mid = (lo + hi) / 2;
    setScale(mid);
    if (fits()) lo = mid;
    else hi = mid;
  }
  setScale(lo);
  return true;
}

/**
 * Fit-to-screen, in order: scale, wrap, trim.
 * 1. Scale: the largest type scale in [SCALE_MIN, SCALE_MAX] at which the board fits
 *    vertically with every row inside its column and every destination on one line.
 * 2. Wrap: if that fails even at the floor, only the names that are too wide for one line
 *    at the floor may wrap (up to 2 lines, preferably after "/"); every other name must stay
 *    on one line. Search again under that rule; if it fails too, stay at the floor.
 *    Names are never truncated.
 * 3. Trim: only at the floor and only while the board is too tall, remove the row with the
 *    latest first train from the platform with the most rows, never a platform's last row.
 *    Horizontal overflow never removes rows.
 */
function fit(platforms) {
  let removed = 0;
  if (els.board.clientHeight === 0) {
    setScale(SCALE_MIN);
    els.board.dataset.trimmed = '0';
    fittedHeaderHeight = els.header.offsetHeight;
    fittedFootHeight = els.foot.offsetHeight;
    return; // hidden (e.g. portrait); refit on resize
  }

  delete els.board.dataset.break;
  const none = new Set();
  if (!searchScale(fitsWith(none))) {
    // searchScale left the floor set: find the names that need to wrap there.
    const dests = [...els.board.querySelectorAll('.dest')];
    const lineHeight = destLineHeight(dests);
    const wrappable = new Set(lineHeight ? dests.filter((d) => lineCount(d, lineHeight) > 1) : []);
    if (wrappable.size === 0 || !searchScale(fitsWith(wrappable))) setScale(SCALE_MIN);
    // Last resort: a single word too wide for its column even at the floor may break mid-word
    // rather than overlap the times.
    if (dests.some((d) => d.scrollWidth > d.clientWidth + 0.5)) els.board.dataset.break = '';
  }

  while (!fitsVertically()) {
    const target = trimTarget(platforms);
    if (!target) break;
    target.rows.pop();
    target.items.pop().remove();
    removed++;
  }
  els.board.dataset.trimmed = String(removed);
  fittedHeaderHeight = els.header.offsetHeight;
  fittedFootHeight = els.foot.offsetHeight;
}

/**
 * The platform to trim next, chosen by measured section height. In the 2-column layout a
 * grid row is as tall as its tallest section, so only the tallest section of a grid row can
 * help (and only if it has more than one row); in the stacked layout every section counts.
 * Among candidates: the tallest, then the one whose last row's first train is latest.
 */
function trimTarget(platforms) {
  const measured = platforms.map((p) => ({ p, top: Math.round(p.section.offsetTop), h: p.section.offsetHeight }));
  let candidates;
  if (els.board.dataset.layout === 'columns') {
    candidates = [];
    const rows = Map.groupBy(measured, (m) => m.top);
    for (const group of rows.values()) {
      const maxH = Math.max(...group.map((m) => m.h));
      const tallest = group.filter((m) => m.h >= maxH - 1);
      if (tallest.every((m) => m.p.rows.length >= 2)) candidates.push(...tallest);
    }
  } else {
    candidates = measured.filter((m) => m.p.rows.length >= 2);
  }
  let best = null;
  for (const m of candidates) {
    if (!best || m.h > best.h + 1 || (Math.abs(m.h - best.h) <= 1 && lastFirst(m.p) > lastFirst(best.p))) best = m;
  }
  return best?.p ?? null;
}

function lastFirst(p) {
  const t = p.rows[p.rows.length - 1].times[0];
  return t.leaving ? 0 : t.minutes;
}

let resizeFrame = 0;
function scheduleRefit() {
  cancelAnimationFrame(resizeFrame);
  resizeFrame = requestAnimationFrame(() => {
    if (state.view === 'board') draw();
  });
}
window.addEventListener('resize', scheduleRefit);

// The header can change height without a new payload or a resize (e.g. the clock going from
// "9:59 PM" to "10:00 PM" pushes a long station name onto a second line), which would make
// #board clip its last rows. Refit then, but only if the height differs from the one the last
// fit ended with, so the fit's own scale changes don't loop.
// The advisory banner (in the header) and the elevator line (in #foot) appearing, disappearing
// or changing length do the same, so #foot is watched too.
let fittedHeaderHeight = -1;
let fittedFootHeight = -1;
const refitObserver = new ResizeObserver(() => {
  if (state.view !== 'board') return;
  if (Math.abs(els.header.offsetHeight - fittedHeaderHeight) > 0.5 ||
      Math.abs(els.foot.offsetHeight - fittedFootHeight) > 0.5) scheduleRefit();
});
refitObserver.observe(els.header);
refitObserver.observe(els.foot);

// ---------- Settings: panel changes ----------

/** Applies new saved settings (and the current overrides) to the board. */
function applySaved(rec) {
  local = rec;
  saveLocal(storage, rec);
  const next = effective(rec.settings, overrides);
  const prev = settings;
  settings = next;
  const px = prev.extras ?? DEFAULT_EXTRAS;
  const nx = next.extras ?? DEFAULT_EXTRAS;
  syncFeeds(); // advisories/elevators switched on → poll now; off → stop and forget the data
  if (next.station !== state.station) {
    switchStation(next.station);
  } else if (next.platform !== prev.platform || next.direction !== prev.direction || next.timesPerRow !== prev.timesPerRow ||
             nx.bikes !== px.bikes || nx.walkMin !== px.walkMin) {
    state.renderedPayload = null; // re-render the current payload with the new filter/times/extras
    update();
  } else {
    applyTheme(); // e.g. a theme change
    renderNotices(state.view);
    panel?.refresh();
  }
}

/**
 * A tap in the panel: drop URL overrides, save to localStorage and apply.
 * Saves what the board is showing plus the change, except when the shown station is unknown or
 * unsaveable: then the stored settings plus the change (an unknown station is never saved).
 */
function changeSettings(patch) {
  const stored = { ...DEFAULTS, ...(local?.settings ?? {}) };
  let v = state.stopped ? { ok: false } : validate({ ...settings, ...patch });
  if (!v.ok) v = validate({ ...stored, ...patch });
  if (!v.ok) v = validate({ ...DEFAULTS, ...patch });
  if (!v.ok) return;
  if (Object.keys(overrides).length > 0) {
    overrides = {};
    history.replaceState(history.state, '', location.pathname + location.hash);
  }
  applySaved({ settings: v.settings });
}

// ---------- Kiosk: self-healing reloads, wake lock, pixel shift, gestures ----------
// See docs/phases/PHASE-5.md. Every reload happens only right after a successful /api/health,
// so the iPad never reloads into Safari's "cannot connect" page.

const loadedAt = Date.now();
const NIGHTLY_RETRY_MS = 60_000;
const RELOAD_STUCK_MS = 30_000; // a location.reload() that did nothing by then is retried
const kiosk = {
  bootBuild: null, // first `build` seen from /api/health (memory only, never stored)
  checking: false, // a health check is in flight
  reloading: false, // reloadIfSafe's health fetch is in flight
  reloadCalled: false, // location.reload() was called; paused until RELOAD_STUCK_MS passes
  recheck: false, // a check was asked for while one was in flight: run it again afterwards
  bootUnknown: false, // the first check failed, so bootBuild may not be the build this page loaded from
  lastNightlyTry: -Infinity,
};

/** GET /api/health (no-store, 5 s timeout). @returns {Promise<object|null>} the body if res.ok, else null. */
async function fetchHealth() {
  const controller = new AbortController();
  const cancelTimeout = armTimeout(controller, HEALTH_TIMEOUT_MS);
  try {
    const res = await fetch('/api/health', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    try {
      return (await res.json()) ?? {};
    } catch (err) {
      return isAbort(err) ? null : {}; // answered OK but unreadable: still reachable
    }
  } catch {
    return null;
  } finally {
    cancelTimeout();
  }
}

/** Reloads only if /api/health answers OK right now; otherwise does nothing (the next trigger retries). */
async function reloadIfSafe() {
  if (kiosk.reloading || kiosk.reloadCalled) return;
  kiosk.reloading = true;
  try {
    const health = await fetchHealth();
    if (health === null) return;
    kiosk.reloadCalled = true;
    // If the reload is ignored or deferred, try again later instead of stopping self-healing for good.
    setTimeout(() => { kiosk.reloadCalled = false; }, RELOAD_STUCK_MS);
    location.reload();
  } finally {
    kiosk.reloading = false;
  }
}

/** Every HEALTH_MS and after offline → reachable: a new `build` means a deploy, so reload. */
async function checkHealth() {
  if (kiosk.reloadCalled) return;
  if (kiosk.checking) {
    kiosk.recheck = true; // e.g. the reconnect check while a doomed periodic one is in flight
    return;
  }
  kiosk.checking = true;
  try {
    const health = await fetchHealth();
    const build = typeof health?.build === 'string' && health.build ? health.build : null;
    if (!build) {
      // Unreachable at startup: the next build seen may already be a newer deploy.
      if (health === null && kiosk.bootBuild === null) kiosk.bootUnknown = true;
      return; // no build field (older server) or unreachable: nothing to do
    }
    if (kiosk.bootBuild === null) {
      kiosk.bootBuild = build;
      // The startup check failed, so this page may be older than `build`: reload once to be sure.
      // reloadIfSafe needs a good health answer, and the next load's first check normally succeeds.
      if (kiosk.bootUnknown) reloadIfSafe();
    } else if (build !== kiosk.bootBuild) reloadIfSafe();
  } finally {
    kiosk.checking = false;
    if (kiosk.recheck) {
      kiosk.recheck = false;
      checkHealth();
    }
  }
}

/** From the 1 s tick: the nightly 03:30 Pacific reload, retried at most once a minute. */
function checkNightly() {
  if (kiosk.reloading || kiosk.reloadCalled) return;
  const now = Date.now();
  if (now - kiosk.lastNightlyTry < NIGHTLY_RETRY_MS) return;
  if (!isNightlyReloadDue({ loadedAt, now })) return;
  kiosk.lastNightlyTry = now;
  reloadIfSafe();
}

// Wake lock: best effort, silent. The real keep-awake is Auto-Lock: Never (docs/IPAD-SETUP.md).
let wakeLock = null;
let wakeLockPending = false;
let wakeLockReleases = 0; // consecutive quick releases → back off the re-request
async function requestWakeLock() {
  if (wakeLock || wakeLockPending || document.visibilityState !== 'visible') return;
  if (typeof navigator.wakeLock?.request !== 'function') return;
  wakeLockPending = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    const grantedAt = Date.now();
    wakeLock = lock;
    lock.addEventListener?.('release', () => {
      if (wakeLock === lock) wakeLock = null;
      // A lock dropped right away (e.g. Low Power Mode) backs off 1 s, 2 s, 4 s … up to 10 min.
      wakeLockReleases = Date.now() - grantedAt < 60_000 ? wakeLockReleases + 1 : 0;
      setTimeout(requestWakeLock, Math.min(1_000 * 2 ** wakeLockReleases, 600_000)); // only while visible
    });
  } catch {
    // unsupported, denied or needs a gesture: the first pointerdown tries again
  } finally {
    wakeLockPending = false;
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') requestWakeLock();
});
// Kept until a lock is held, in case WebKit wants a user gesture.
document.addEventListener('pointerdown', () => { if (!wakeLock) requestWakeLock(); }, { passive: true });

// Anti-burn-in: #app moves through a fixed ±2 px cycle, one step every 3 min, no transition.
let shiftStep = 0;
function applyShift() {
  const { x, y } = pixelShift(shiftStep);
  app.style.setProperty('--shift-x', `${x}px`);
  app.style.setProperty('--shift-y', `${y}px`);
}
setInterval(() => {
  shiftStep++;
  applyShift();
}, PIXEL_STEP_MS);

// No pinch-zoom (WebKit gesture events) or double-tap zoom; the long-press is untouched.
for (const type of ['gesturestart', 'gesturechange']) {
  document.addEventListener(type, (e) => e.preventDefault(), { passive: false });
}
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

// ---------- Start ----------

const panel = initPanel({
  getContext: () => ({
    settings: { ...settings, station: state.station },
    platforms: Array.isArray(state.payload?.platforms) ? state.payload.platforms : [],
    theme: themeState.result,
  }),
  onStation: (abbr) => changeSettings({ station: abbr, platform: null, direction: null }),
  onFilter: ({ platform, direction }) => changeSettings({ platform, direction }),
  onTimes: (timesPerRow) => changeSettings({ timesPerRow }),
  onTheme: (patch) => changeSettings({ theme: { ...settings.theme, ...patch } }),
  onExtras: (patch) => changeSettings({ extras: { ...extrasOf(), ...patch } }),
});

// Render from local/URL settings right away.
setInterval(() => {
  update();
  checkNightly();
}, TICK_MS);
switchStation(state.station);
syncFeeds();
applyShift();
requestWakeLock();
checkHealth();
setInterval(checkHealth, HEALTH_MS);
