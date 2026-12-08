// Board page: polling loop, rendering, fit-to-screen, clock and footer.
// All API text goes through textContent; line colors only through safeColor (in buildRows).
import { buildRows, formatTime, dataAgeMs, freshness, formatAge, formatClock } from './model.js';

const POLL_MS = 15_000;
const FETCH_TIMEOUT_MS = 12_000;
const TICK_MS = 1_000;
const DEFAULT_STATION = 'EMBR';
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

const stationParam = new URLSearchParams(location.search).get('station');
const station = (stationParam?.trim() || DEFAULT_STATION).toUpperCase();

const state = {
  payload: null, // last good response
  receivedAt: 0, // client clock when it arrived
  outcome: null, // 'ok' | 'offline' (our server unreachable) | 'upstream' (server up, BART not)
  failure: null, // for the waiting state: 'upstream' | 'offline'
  stopped: false,
  inFlight: false,
  pollDue: false,
  timer: 0,
  lastStart: -Infinity, // client clock when the last request started
  view: 'loading',
  renderedPayload: null,
};

// ---------- Polling ----------

// The next poll is armed when a request starts, so the cadence is a steady 15 s regardless of
// latency. Requests never overlap: the 12 s timeout ends a request before the next one is due,
// and if one is somehow still running, the due poll runs right after it finishes.
async function poll() {
  if (state.stopped) return;
  if (state.inFlight) {
    state.pollDue = true;
    return;
  }
  state.inFlight = true;
  state.lastStart = Date.now();
  clearTimeout(state.timer);
  state.timer = setTimeout(poll, POLL_MS);
  try {
    let res;
    try {
      res = await fetch(`/api/departures/${encodeURIComponent(station)}`, {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      onFailure('offline');
      return;
    }
    if (res.status === 404) {
      let body = null;
      try {
        body = await res.json();
      } catch (err) {
        if (isAbort(err)) {
          onFailure('offline');
          return;
        }
      }
      if (body?.error === 'unknown_station') {
        stop();
        return;
      }
      onFailure('upstream');
      return;
    }
    if (!res.ok) {
      onFailure('upstream');
      return;
    }
    let payload;
    try {
      payload = await res.json();
    } catch (err) {
      // A timeout while reading the body means our server stopped answering.
      onFailure(isAbort(err) ? 'offline' : 'upstream');
      return;
    }
    if (!payload || !Array.isArray(payload.platforms)) {
      onFailure('upstream');
      return;
    }
    state.payload = payload;
    state.receivedAt = Date.now();
    state.outcome = 'ok';
    state.failure = null;
  } finally {
    state.inFlight = false;
    update();
    if (state.pollDue && !state.stopped) {
      state.pollDue = false;
      poll();
    }
  }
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

// Coming back into view: poll now only if a poll is overdue; otherwise keep the timer.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || state.inFlight || state.stopped) return;
  if (Date.now() - state.lastStart >= POLL_MS) poll();
});

// ---------- View ----------

function setView(view) {
  if (state.view === view) return;
  state.view = view;
  els.body.dataset.state = view;
}

function update() {
  els.clock.textContent = formatClock(new Date());

  if (state.stopped) {
    els.message.textContent = `Unknown station "${station}"`;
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

  els.name.textContent = typeof p.station?.name === 'string' ? p.station.name : station;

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

  const rows = buildRows(p.platforms);
  if (f.noData) {
    els.message.textContent = `No live data · last update ${lastUpdate}`;
    setView('nodata');
  } else if (rows.length === 0) {
    els.message.textContent = 'No scheduled departures';
    setView('empty');
  } else {
    const wasHidden = state.view !== 'board';
    els.message.textContent = '';
    setView('board');
    if (wasHidden || state.renderedPayload !== p) renderBoard(rows, p);
  }
  els.board.classList.toggle('is-dim', f.dim);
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

// ---------- Start ----------

if (!STATION_RE.test(station)) {
  stop();
  update();
} else {
  update();
  setInterval(update, TICK_MS);
  poll();
}
