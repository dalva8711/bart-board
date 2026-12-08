// Board page: settings, polling loop, rendering, fit-to-screen, clock and footer.
// All API text goes through textContent; line colors only through safeColor (in buildRows).
import { buildRows, filterPlatforms, formatTime, dataAgeMs, freshness, formatAge, formatClock } from './model.js';
import { DEFAULTS, parseUrlOverrides, loadLocal, saveLocal, resolveStartup, effective, validate } from './settings.js';
import { initPanel } from './panel.js';
import { resolveTheme, FALLBACK_COORDS } from './theme.js';
import { backoffDelay, isNightlyReloadDue, pixelShift, PIXEL_STEP_MS, HEALTH_MS, HEALTH_TIMEOUT_MS } from './kiosk.js';

const POLL_MS = 15_000;
const FETCH_TIMEOUT_MS = 12_000;
const TICK_MS = 1_000;
const SETTINGS_TIMEOUT_MS = 12_000;
const SETTINGS_RETRY_MS = 60_000;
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
};

// ---------- Settings ----------
// defaults < saved (localStorage, synced with the server) < URL overrides (this load only).
// See docs/phases/PHASE-3.md, "Client: where settings come from".

function getStorage() {
  try {
    return window.localStorage;
  } catch {
    return null; // storage disabled: the board works from the server copy or defaults
  }
}
const storage = getStorage();

let overrides = parseUrlOverrides(location.search);
let local = loadLocal(storage); // { settings, savedAt, pending } | null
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
  if (result.kind !== 'offline') retrySettings(); // our server answered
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

/** Destination text with a line-break opportunity after each "/" (DOM nodes, never innerHTML). */
function destination(name) {
  const span = el('span', 'dest');
  const parts = name.split('/');
  parts.forEach((part, i) => {
    if (i < parts.length - 1) span.append(`${part}/`, document.createElement('wbr'));
    else span.append(part);
  });
  return span;
}

function draw() {
  if (!fullRows) return;
  // Work on copies so trimming never touches the model.
  const platforms = fullRows.map((p) => ({ ...p, rows: [...p.rows], items: [] }));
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
      li.append(bar, destination(r.destination));
      r.times.forEach((t, i) => li.append(el('span', `t t${i + 1}`, formatTime(t))));
      if (r.cars != null) li.append(el('span', 'cars', `${r.cars} car`));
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

/** The board's content is no taller than its grid area. */
function fitsVertically() {
  const b = els.board;
  return b.scrollHeight <= b.clientHeight + 1;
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
    return; // hidden (e.g. portrait); refit on resize
  }

  const none = new Set();
  if (!searchScale(fitsWith(none))) {
    // searchScale left the floor set: find the names that need to wrap there.
    const dests = [...els.board.querySelectorAll('.dest')];
    const lineHeight = destLineHeight(dests);
    const wrappable = new Set(lineHeight ? dests.filter((d) => lineCount(d, lineHeight) > 1) : []);
    if (wrappable.size === 0 || !searchScale(fitsWith(wrappable))) setScale(SCALE_MIN);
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
let fittedHeaderHeight = -1;
new ResizeObserver(() => {
  if (state.view === 'board' && Math.abs(els.header.offsetHeight - fittedHeaderHeight) > 0.5) scheduleRefit();
}).observe(els.header);

// ---------- Settings: panel changes and server sync ----------

/** Applies new saved settings (and the current overrides) to the board. */
function applySaved(rec) {
  local = rec;
  saveLocal(storage, rec);
  const next = effective(rec.settings, overrides);
  const prev = settings;
  settings = next;
  if (next.station !== state.station) {
    switchStation(next.station);
  } else if (next.platform !== prev.platform || next.direction !== prev.direction || next.timesPerRow !== prev.timesPerRow) {
    state.renderedPayload = null; // re-render the current payload with the new filter/times
    update();
  } else {
    applyTheme(); // e.g. a theme change
    panel?.refresh();
  }
}

/**
 * A tap in the panel: drop URL overrides, save locally as pending, push to the server.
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
  applySaved({ settings: v.settings, savedAt: local?.savedAt ?? null, pending: true });
  pushSettings();
}

// The last copy the server accepted (PUT 200 or adopted from GET). A record that isn't pending
// was synced or adopted, or is an old record from before syncing existed.
let confirmed = local && !local.pending ? local : null;

let putting = false; // at most one PUT at a time

/**
 * Sends the local copy while it is pending, one PUT at a time. If `local` changed while a PUT
 * was out, the latest copy is sent next, so the server never ends up with an older copy and a
 * newer savedAt. A network/timeout/5xx failure leaves `pending` set for a later retry.
 */
async function pushSettings() {
  if (putting) return; // the running loop picks up the latest local when its PUT finishes
  putting = true;
  try {
    while (local?.pending) {
      const sent = local;
      const r = await putOnce(sent.settings);
      if (r.kind === 'failed') return;
      if (r.kind === 'ok') confirmed = { settings: sent.settings, savedAt: r.savedAt, pending: false };
      if (local !== sent) continue; // changed meanwhile: send the latest
      if (r.kind === 'ok') {
        local = confirmed;
        saveLocal(storage, local);
      } else {
        // The server refuses this copy (e.g. a station it doesn't know): retrying won't help.
        // Go back to the last accepted copy (or defaults) so a reload doesn't bring it back.
        applySaved(confirmed ?? { settings: { ...DEFAULTS }, savedAt: null, pending: false });
      }
    }
  } finally {
    putting = false;
  }
}

/** @returns {Promise<{ kind: 'ok', savedAt: string|null } | { kind: 'rejected' } | { kind: 'failed' }>} */
async function putOnce(body) {
  const controller = new AbortController();
  const cancelTimeout = armTimeout(controller, SETTINGS_TIMEOUT_MS);
  try {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (res.ok) {
      const json = await res.json();
      const savedAt = typeof json?.savedAt === 'string' && Number.isFinite(Date.parse(json.savedAt)) ? json.savedAt : null;
      return { kind: 'ok', savedAt };
    }
    if (res.status >= 400 && res.status < 500) return { kind: 'rejected' };
    return { kind: 'failed' };
  } catch {
    return { kind: 'failed' };
  } finally {
    cancelTimeout();
  }
}

let synced = false; // the startup GET has been answered and acted on
let syncing = false;

/** Startup sync with GET /api/settings, per resolveStartup. Retried until the server answers. */
async function syncSettings() {
  if (syncing) return;
  syncing = true;
  try {
    const before = local;
    let server = null;
    const controller = new AbortController();
    const cancelTimeout = armTimeout(controller, SETTINGS_TIMEOUT_MS);
    try {
      const res = await fetch('/api/settings', {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (res.ok) {
        const body = await res.json();
        server = { settings: body?.settings ?? null, savedAt: body?.savedAt ?? null };
      }
    } catch {
      server = null;
    } finally {
      cancelTimeout();
    }
    if (server === null) return; // keep local; retried later
    synced = true;
    // A panel tap happened meanwhile: its own PUT carries the latest copy.
    if (local !== before) return;
    const decision = resolveStartup(local, server);
    if (decision.action === 'adopt') {
      confirmed = { settings: decision.settings, savedAt: decision.savedAt, pending: false };
      applySaved(confirmed);
    } else if (decision.action === 'push') {
      pushSettings();
    }
  } finally {
    syncing = false;
  }
}

/**
 * Retries a failed startup sync or a pending save. Called after any response from our own
 * server (it is up, even if BART isn't) and on a slow timer, so it also happens in the unknown
 * or waiting states. At most one sync or PUT is ever in flight.
 */
function retrySettings() {
  if (syncing || putting) return;
  if (!synced) syncSettings();
  else if (local?.pending) pushSettings();
}
setInterval(retrySettings, SETTINGS_RETRY_MS);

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
});

// Render from local/URL settings right away; the server sync runs alongside the first poll.
setInterval(() => {
  update();
  checkNightly();
}, TICK_MS);
switchStation(state.station);
syncSettings();
applyShift();
requestWakeLock();
checkHealth();
setInterval(checkHealth, HEALTH_MS);
