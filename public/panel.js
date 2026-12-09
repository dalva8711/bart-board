// Settings sheet: hidden long-press detector, <dialog id="settings">, station search, filter,
// times, theme and extras controls, 60 s inactivity auto-close. The board owns the settings; this module only
// reports taps through the callbacks. All API text goes through textContent.
import { matchStation } from './settings.js';
import { DEFAULT_THEME, THEME_MODES, formatHHMM, stepTime } from './theme.js';
import { formatClock } from './model.js';
import { DEFAULT_EXTRAS, stepWalk } from './extras.js';

const LONG_PRESS_MS = 1_500;
const MOVE_TOLERANCE_PX = 12;
const AUTO_CLOSE_MS = 60_000;
const STATIONS_TIMEOUT_MS = 12_000;
const ABBR_RE = /^[A-Z0-9]{4}$/;
const STATIONS_RETRY_MS = 10_000;

/**
 * @param {{
 *   getContext: () => { settings: { station: string, platform: number|null, direction: string|null, timesPerRow: number,
 *                                   theme: { mode: string, darkFrom: string, darkTo: string, nightDim: boolean },
 *                                   extras: { advisories: boolean, elevators: boolean, bikes: boolean, walkMin: number } },
 *                       platforms: { platform: number, directions: string[] }[],
 *                       theme: { theme: 'light'|'dark', night: boolean, nextChange: Date|null } | null },
 *   onStation: (abbr: string) => void,
 *   onFilter: (filter: { platform: number|null, direction: string|null }) => void,
 *   onTimes: (n: number) => void,
 *   onTheme: (patch: { mode?: string, darkFrom?: string, darkTo?: string, nightDim?: boolean }) => void,
 *   onExtras: (patch: { advisories?: boolean, elevators?: boolean, bikes?: boolean, walkMin?: number }) => void,
 * }} hooks
 */
export function initPanel({ getContext, onStation, onFilter, onTimes, onTheme, onExtras }) {
  const $ = (id) => document.getElementById(id);
  const dialog = $('settings');
  // Filled in by build() on first open.
  let filterBox, timesBox, search, list, listStatus, listMsg, retryBtn, done;
  let themeBox, scheduleBox, darkFromOut, darkToOut, nightBox, themeStatus;
  let extrasBox, walkOut;

  let stations = null; // [{ abbr, name, city }] once loaded
  let loadingStations = false;
  let stationsRetry = 0; // timer: retry the station list while the sheet is open
  let filterKey = '';
  let closeTimer = 0;
  let downInside = false; // did the current press start inside the open sheet?

  // ---------- Long-press (Pointer Events, so mouse and touch both work) ----------

  // Only the pointer being timed is tracked, and only until it ends, moves, or anything else
  // happens; multi-touch is detected per event (isPrimary), so a missed pointerup can't leave
  // stale state that blocks later presses.
  const press = { id: null, x: 0, y: 0, timer: 0 };

  function cancelPress() {
    clearTimeout(press.timer);
    press.timer = 0;
    press.id = null;
  }

  document.addEventListener('pointerdown', (e) => {
    downInside = dialog.open && dialog.contains(e.target);
    if (dialog.open) {
      cancelPress();
      return;
    }
    if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) {
      cancelPress(); // second finger while one is held, or not a primary click
      return;
    }
    cancelPress();
    press.id = e.pointerId;
    press.x = e.clientX;
    press.y = e.clientY;
    press.timer = setTimeout(() => {
      press.timer = 0;
      press.id = null;
      open();
    }, LONG_PRESS_MS);
  }, true);

  document.addEventListener('pointermove', (e) => {
    if (e.pointerId !== press.id) return;
    if (Math.hypot(e.clientX - press.x, e.clientY - press.y) > MOVE_TOLERANCE_PX) cancelPress();
  }, true);

  const release = (e) => {
    if (e.pointerId === press.id) cancelPress();
  };
  document.addEventListener('pointerup', release, true);
  document.addEventListener('pointercancel', release, true);
  document.addEventListener('lostpointercapture', release, true);
  window.addEventListener('blur', cancelPress);

  // No context menu from a long hold (iOS callout is already off in CSS).
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  // A click only counts if its press started inside the open sheet, so the release of the
  // long-press that opened it can never hit a control. Keyboard clicks (detail 0) are fine.
  dialog.addEventListener('click', (e) => {
    if (e.detail !== 0 && !downInside) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  // ---------- Open / close ----------

  function open() {
    if (dialog.open) return;
    if (window.matchMedia?.('(orientation: portrait)').matches) return;
    build();
    cancelPress();
    search.value = '';
    render(true);
    dialog.showModal();
    armAutoClose();
    if (!stations) loadStations();
    else scrollToCurrent();
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  function armAutoClose() {
    clearTimeout(closeTimer);
    closeTimer = setTimeout(close, AUTO_CLOSE_MS);
  }

  dialog.addEventListener('close', () => {
    clearTimeout(closeTimer);
    closeTimer = 0;
    cancelPress();
    clearTimeout(stationsRetry);
    stationsRetry = 0;
    search?.blur();
  });
  for (const type of ['pointerdown', 'keydown', 'input']) {
    dialog.addEventListener(type, () => {
      if (dialog.open) armAutoClose();
    });
  }

  // ---------- Controls ----------

  function button(className, label, data) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = label;
    for (const [k, v] of Object.entries(data)) b.dataset[k] = v;
    return b;
  }

  function filterValue({ platform, direction }) {
    if (platform != null) return `platform-${platform}`;
    if (direction === 'North') return 'north';
    if (direction === 'South') return 'south';
    return 'all';
  }

  function renderFilter(ctx) {
    const nums = new Set();
    for (const p of ctx.platforms ?? []) if (Number.isInteger(p?.platform)) nums.add(p.platform);
    if (Number.isInteger(ctx.settings.platform)) nums.add(ctx.settings.platform); // can always be cleared
    const sorted = [...nums].sort((a, b) => a - b);
    const value = filterValue(ctx.settings);
    const key = `${sorted.join(',')}|${value}`;
    if (key === filterKey) return;
    filterKey = key;

    const options = [
      button('filter-option', 'All', { filter: 'all' }),
      button('filter-option', 'North', { filter: 'north' }),
      button('filter-option', 'South', { filter: 'south' }),
      ...sorted.map((n) => button('filter-option', `Platform ${n}`, { filter: `platform-${n}` })),
    ];
    for (const b of options) b.setAttribute('aria-pressed', String(b.dataset.filter === value));
    filterBox.replaceChildren(...options);
  }

  function renderTimes(ctx) {
    for (const b of timesBox.querySelectorAll('.times-option')) {
      b.setAttribute('aria-pressed', String(Number(b.dataset.times) === ctx.settings.timesPerRow));
    }
  }

  function wireFilter() {
    filterBox.addEventListener('click', (e) => {
      const b = e.target.closest('.filter-option');
      if (!b) return;
      const f = b.dataset.filter;
      if (f === 'all') onFilter({ platform: null, direction: null });
      else if (f === 'north') onFilter({ platform: null, direction: 'North' });
      else if (f === 'south') onFilter({ platform: null, direction: 'South' });
      else {
        const n = Number(f.replace('platform-', ''));
        if (Number.isInteger(n)) onFilter({ platform: n, direction: null });
      }
    });

    timesBox.addEventListener('click', (e) => {
      const b = e.target.closest('.times-option');
      if (b) onTimes(Number(b.dataset.times));
    });
  }

  // ---------- Theme ----------

  const themeOf = (ctx) => ctx.settings.theme ?? DEFAULT_THEME;

  function renderTheme(ctx) {
    const t = themeOf(ctx);
    for (const b of themeBox.querySelectorAll('.theme-option')) {
      b.setAttribute('aria-pressed', String(b.dataset.mode === t.mode));
    }
    scheduleBox.hidden = t.mode !== 'schedule';
    setText(darkFromOut, formatHHMM(t.darkFrom));
    setText(darkToOut, formatHHMM(t.darkTo));
    for (const b of nightBox.querySelectorAll('.night-option')) {
      b.setAttribute('aria-pressed', String((b.dataset.night === 'on') === t.nightDim));
    }
    setText(themeStatus, themeStatusText(t, ctx.theme));
  }

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  /** "Dark now · light at 7:12 AM", "Following the iPad setting", … */
  function themeStatusText(t, r) {
    if (!r) return '';
    const now = r.theme === 'dark' ? 'Dark now' : 'Light now';
    const dim = r.night ? ' · dimmed' : '';
    if (t.mode === 'system') return `Following the iPad setting · ${now.toLowerCase()}${dim}`;
    if (t.mode === 'light') return 'Always light';
    if (t.mode === 'dark') return `Always dark${dim}`;
    if (!r.nextChange) return `${now}${dim}`;
    return `${now}${dim} · ${r.theme === 'dark' ? 'light' : 'dark'} at ${formatClock(r.nextChange)}`;
  }

  function wireTheme() {
    themeBox.addEventListener('click', (e) => {
      const b = e.target.closest('.theme-option');
      if (b && THEME_MODES.includes(b.dataset.mode)) onTheme({ mode: b.dataset.mode });
    });
    scheduleBox.addEventListener('click', (e) => {
      const b = e.target.closest('.schedule-step');
      if (!b) return;
      const field = b.dataset.field;
      const step = Number(b.dataset.step);
      if ((field !== 'darkFrom' && field !== 'darkTo') || (step !== 30 && step !== -30)) return;
      const t = themeOf(getContext());
      const other = field === 'darkFrom' ? t.darkTo : t.darkFrom;
      onTheme({ [field]: stepTime(t[field], step, other) });
    });
    nightBox.addEventListener('click', (e) => {
      const b = e.target.closest('.night-option');
      if (b) onTheme({ nightDim: b.dataset.night === 'on' });
    });
  }

  // ---------- Extras ----------

  const TOGGLES = ['advisories', 'elevators', 'bikes'];
  const extrasOf = (ctx) => ctx.settings.extras ?? DEFAULT_EXTRAS;

  function renderExtras(ctx) {
    const x = extrasOf(ctx);
    for (const box of extrasBox.querySelectorAll('.extras-toggle')) {
      const on = x[box.dataset.extra] === true;
      for (const b of box.querySelectorAll('.extra-option')) {
        b.setAttribute('aria-pressed', String((b.dataset.on === 'true') === on));
      }
    }
    setText(walkOut, x.walkMin > 0 ? `${x.walkMin} min` : 'Off');
  }

  function wireExtras() {
    extrasBox.addEventListener('click', (e) => {
      const opt = e.target.closest('.extra-option');
      if (opt) {
        const key = opt.closest('.extras-toggle')?.dataset.extra;
        if (TOGGLES.includes(key)) onExtras({ [key]: opt.dataset.on === 'true' });
        return;
      }
      const step = e.target.closest('.walk-step');
      if (!step) return;
      const n = Number(step.dataset.step);
      if (n !== 1 && n !== -1) return;
      const cur = extrasOf(getContext()).walkMin;
      const next = stepWalk(cur, n);
      if (next !== cur) onExtras({ walkMin: next });
    });
  }

  // ---------- Stations ----------

  async function loadStations() {
    if (loadingStations || stations) return;
    clearTimeout(stationsRetry);
    stationsRetry = 0;
    loadingStations = true;
    setStatus('Loading stations…');
    // Plain timer on our own controller (see armTimeout in board.js for why not AbortSignal.timeout).
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), STATIONS_TIMEOUT_MS);
    try {
      const res = await fetch('/api/stations', {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const body = res.ok ? await res.json() : null;
      const got = Array.isArray(body?.stations) ? body.stations : [];
      const clean = got
        .filter((s) => typeof s?.abbr === 'string' && ABBR_RE.test(s.abbr) && typeof s.name === 'string')
        .map((s) => ({ abbr: s.abbr, name: s.name, city: typeof s.city === 'string' ? s.city : '' }));
      if (clean.length === 0) throw new Error('no stations');
      stations = clean;
      buildStationList();
      listStatus.hidden = true;
      if (dialog.open) scrollToCurrent();
    } catch {
      setStatus('Can’t load the station list', true);
      if (dialog.open) stationsRetry = setTimeout(loadStations, STATIONS_RETRY_MS);
    } finally {
      clearTimeout(timer);
      loadingStations = false;
    }
  }

  function setStatus(text, retry = false) {
    listMsg.textContent = text;
    retryBtn.hidden = !retry;
    listStatus.hidden = false;
  }

  function buildStationList() {
    const frag = document.createDocumentFragment();
    for (const s of stations) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'station-option';
      b.setAttribute('role', 'option');
      b.dataset.abbr = s.abbr;
      const name = document.createElement('span');
      name.className = 'station-name';
      name.textContent = s.name;
      const city = document.createElement('span');
      city.className = 'station-city';
      city.textContent = s.city;
      b.append(name, city);
      b._station = s;
      frag.append(b);
    }
    list.replaceChildren(frag);
    applySearch();
    renderCurrent(getContext(), true);
  }

  let currentKey = null;
  function renderCurrent(ctx, force = false) {
    if (!force && currentKey === ctx.settings.station) return;
    currentKey = ctx.settings.station;
    for (const b of list.querySelectorAll('.station-option')) {
      const on = b.dataset.abbr === ctx.settings.station;
      b.setAttribute('aria-selected', String(on));
      if (on) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    }
  }

  function applySearch() {
    const q = search.value;
    let shown = 0;
    for (const b of list.querySelectorAll('.station-option')) {
      const hit = matchStation(b._station, q);
      b.hidden = !hit;
      if (hit) shown++;
    }
    if (stations) {
      if (shown === 0) setStatus('No matching stations');
      else listStatus.hidden = true;
    }
  }

  function scrollToCurrent() {
    const cur = list.querySelector('.station-option[aria-current="true"]:not([hidden])');
    // Scroll the list only (scrollIntoView could move other ancestors).
    list.scrollTop = cur ? Math.max(0, cur.offsetTop - (list.clientHeight - cur.offsetHeight) / 2) : 0;
  }

  function wireStations() {
    search.addEventListener('input', () => {
      applySearch();
      list.scrollTop = 0;
    });
    // Return on the on-screen keyboard just hides the keyboard.
    search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        search.blur();
      }
    });

    list.addEventListener('click', (e) => {
      const b = e.target.closest('.station-option');
      if (b && ABBR_RE.test(b.dataset.abbr)) onStation(b.dataset.abbr);
    });
    retryBtn.addEventListener('click', () => {
      if (!stations) loadStations();
    });
  }

  /** Clones the sheet from its <template> the first time it opens. */
  function build() {
    if (done) return;
    dialog.append($('settings-template').content.cloneNode(true));
    filterBox = $('settings-filter');
    timesBox = $('settings-times');
    search = $('settings-search');
    list = $('settings-stations');
    listStatus = $('settings-stations-box');
    listMsg = $('settings-stations-status');
    retryBtn = $('settings-stations-retry');
    themeBox = $('settings-theme');
    scheduleBox = $('settings-schedule');
    darkFromOut = $('settings-dark-from');
    darkToOut = $('settings-dark-to');
    nightBox = $('settings-night');
    themeStatus = $('settings-theme-status');
    extrasBox = $('settings-extras');
    walkOut = $('settings-walk-value');
    done = $('settings-done');
    done.addEventListener('click', close);
    wireFilter();
    wireTheme();
    wireExtras();
    wireStations();
  }

  // ---------- Render ----------

  function render(force = false) {
    if ((!dialog.open && !force) || !done) return;
    const ctx = getContext();
    if (force) filterKey = '';
    renderFilter(ctx);
    renderTimes(ctx);
    renderTheme(ctx);
    renderExtras(ctx);
    renderCurrent(ctx, force);
  }

  return {
    open,
    close,
    /** Re-renders the controls if the sheet is open (cheap when nothing changed). */
    refresh: () => render(false),
    isOpen: () => dialog.open,
  };
}
