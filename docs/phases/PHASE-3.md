# Phase 3: Station selection & settings

**Status:** Built and verified (2026-12-07). Real-iPad check is Phase 5.
**Owner:** `board-ui` + `bart-backend` · **Verified by:** `qa-playwright`
**Goal:** pick the station (and optionally one platform or direction, and 2 or 3 times per row) from a hidden settings sheet. Settings survive reloads, a cleared Safari cache and server restarts, and the board stays clutter-free.

## Context / what I checked (2026-12-07)

| Check | Result |
|-------|--------|
| Board (Phase 2) | `public/board.js` reads `station` once from `?station=` (a `const`, default EMBR) and polls `/api/departures/:abbr` every 15 s. `unknown` state calls `stop()` for good. `buildRows(platforms, timesPerRow = 3)` already takes the times count. |
| Stations API | `GET /api/stations` returns `{ stations: [{ abbr, name, city, lat, lon }], updatedAt }`, sorted by name, with a snapshot fallback. It never fails. |
| Platforms | The station list has **no platform info**. Platform numbers and directions are only known from the current departures payload (`platforms[].platform`, `.directions`). |
| Server | `server/app.js` has no body parsing and no writable storage. The error handler answers 500 for everything, so a JSON parse error (400) or an oversized body (413) would show up as 500. |
| Express 5 (Context7) | `express.json({ limit })` (body-parser 2.3): `req.body` is `undefined` when there's no body. Invalid `limit` values now throw at startup. Parser errors carry `err.status` (400/413). |
| Playwright (Context7) | `page.touchscreen` can only tap (`hasTouch` needed). A long-press is simulated with `page.mouse.down()` + `page.clock.runFor(1500)` + `mouse.up()`. This works because the app uses **Pointer Events**, which fire for both mouse and touch. |
| UI tests | All specs share one mock server on 8181 and run in parallel, so they can't share real server-side settings (see Test plan). |

## Decisions made with the user
- **Long-press anywhere on screen** (1.5 s, finger kept still). This works in every state, including "Unknown station" and "Can't reach the board server", when settings are most needed.
- **Changes apply instantly** and are saved on every tap. "Done" and the 60 s auto-close only close the sheet.

## Scope
**In:** every Phase 3 item in PLAN.md.
**Deferred / not done:**
- Theme section of the panel: it appears in Phase 4. No empty placeholder now (no clutter). The settings schema gets its `theme` key in Phase 4.
- Picking up a settings change made elsewhere (e.g. from the server in Phase 7's runbook) **without reloading the iPad**. Phase 5's version check / nightly reload covers it. Noted as a follow-up.
- First-launch auto-open of the picker: not needed, because EMBR stays the default (DECISIONS.md).

## Files

```
server/settings-store.js     NEW. createSettingsStore({ file }) → { read(), write(settings) }.
                             File store: atomic write (tmp + rename), writes serialized. A missing file
                             means null. An unreadable/corrupt file means null, logged once without contents.
                             createMemoryStore() for --mock and tests.
server/settings.js           NEW. validateSettings(body, stationAbbrs) → { ok, settings } | { ok:false }.
server/app.js                + GET/PUT /api/settings, express.json({ limit: '2kb' }) on that route only.
                             Error handler respects err.status 400/413 from the parser. New option
                             createApp({ settingsStore }). Mock mode uses the memory store.
server/index.js              Pass the file store: path.join(rootDir, 'data', 'settings.json').
tests/server/settings.test.js  NEW. Validation, store (tmp dir), endpoints.
public/settings.js           NEW, pure (no DOM; storage and fetch are injected so node --test runs it):
                             DEFAULTS, parseUrlOverrides(search), validate(obj), loadLocal(storage),
                             saveLocal(storage, rec), resolveStartup(local, server), effective(saved, overrides).
public/model.js              + filterPlatforms(platforms, { platform, direction }).
public/panel.js              NEW. DOM: long-press detector, <dialog> settings sheet, station search,
                             filter and times controls, 60 s inactivity auto-close.
public/board.js              Station and filter become mutable. switchStation() restarts polling (generation
                             counter so a late response for the old station is ignored). `unknown` can be left
                             by choosing a station. Startup loads settings before the first poll.
public/index.html            + <dialog id="settings"> markup.
public/styles.css            + sheet styles (dark tokens only; big targets ≥ 56 px).
tests/public/settings.test.js  NEW. Unit tests for settings.js and filterPlatforms.
tests/ui/settings.spec.js    NEW. Playwright specs (below). tests/ui/board.spec.js gets the auto settings stub.
.gitignore                   + data/
```

## Contracts

### Settings object (v1)
```js
{ station: "MONT",          // ^[A-Z0-9]{4}$ and must be in the station list (server checks)
  platform: null | 2,       // integer 1–9, or null = all platforms
  direction: null | "North" | "South",
  timesPerRow: 2 | 3 }      // default 3
```
- The UI offers **one filter choice**: All · North · South · Platform N (N from the current payload). Choosing one clears the other. The server accepts both set at once (it's just an intersection).
- Unknown keys are rejected (400). Phase 4 extends the schema with `theme`.
- Changing station resets the filter to All, because platform numbers differ between stations.

### Server API
| Request | Response |
|---------|----------|
| `GET /api/settings` | `200 { settings: {...} \| null, savedAt: ISO \| null }` |
| `PUT /api/settings` (JSON body = settings object) | `200 { settings, savedAt }`. `savedAt` is the server clock. |
| Invalid body / unknown station | `400 { error: "invalid_settings" }` |
| Malformed JSON | `400 { error: "bad_request" }` · body > 2 kb: `413 { error: "too_large" }` |
| Write fails (disk) | `500 { error: "internal" }`. Logs the error name only. |

Storage: `data/settings.json` (git-ignored, created on first write, `fs.mkdir({ recursive: true })`). The file holds `{ settings, savedAt }`. Node's `fs.rename` replaces an existing file on Windows too. `--mock` keeps settings in memory so `npm run mock` and `npm run test:ui` never touch the real file.

### Client: where settings come from
1. **Defaults:** `{ station: "EMBR", platform: null, direction: null, timesPerRow: 3 }`.
2. **Saved:** `localStorage["bartBoard.settings.v1"] = { settings, savedAt, pending }`.
   - `savedAt` is the server's value from the last successful PUT/GET (`null` if never synced). `pending: true` means a local change hasn't reached the server yet.
   - Startup: render from local right away (no waiting on the network), then `GET /api/settings`:
     - Local empty → adopt the server copy (PLAN.md: "server copy wins if local is empty").
     - Local `pending` → PUT local to the server (the iPad's latest change wins).
     - Otherwise, the server `savedAt` is newer than local `savedAt` → adopt the server copy (changed from another device).
     - The server is unreachable → keep local, retry the sync on the next load and after the next successful departures poll.
   - `localStorage` errors (private mode, quota) are caught: the board still works from the server copy or defaults.
3. **URL overrides:** `?station=MONT&platform=2&dir=north&times=2`. They apply for this page load only and are never saved. Invalid `platform`/`dir`/`times` values are ignored. An invalid `station` keeps today's behavior (the "Unknown station" state). When the user changes something in the panel, the overrides are dropped (`history.replaceState`) so the board shows what was saved.

### Long-press and panel
- **Long-press:** `pointerdown` anywhere on the page arms a 1.5 s timer. `pointerup`, `pointercancel`, a second pointer, or moving > 12 px cancels it. Nothing visible happens during the hold. CSS keeps the iOS callout and selection off (already set).
- **Sheet:** `<dialog id="settings">` opened with `showModal()`, full screen, dark tokens. Left column: Filter (segmented buttons), Times per row (2 / 3), Done. Right column: a search field plus a scrollable station list (name + city, current station marked). Search matches name, abbreviation or city, ignoring case and accents. Every target is ≥ 56 px tall. The sheet scrolls internally; the board never scrolls.
- **Auto-close:** 60 s with no pointer, key or input event inside the sheet. Escape and Done also close it. Closing returns to the board immediately.
- Text from the API goes through `textContent` only.

### DOM hooks for tests
`#settings[open]`, `#settings-search`, `.station-option[data-abbr]` with `aria-selected` / `aria-current`, `.filter-option[data-filter="all|north|south|platform-2"]`, `.times-option[data-times="2|3"]`, `#settings-done`.

## Agents and order
1. **Main session:** save this plan as `docs/phases/PHASE-3.md`; add `data/` to `.gitignore`.
2. **In parallel** (the contract above is fixed, so neither waits on the other):
   - **`bart-backend`:** `settings.js`, `settings-store.js`, the endpoints, the error-handler fix, `tests/server/settings.test.js`. `npm test` must pass.
   - **`board-ui`:** `settings.js` + `filterPlatforms` + `tests/public/settings.test.js` first, then `panel.js`, `board.js`, `index.html`, `styles.css`. Develops against the contract and smoke-checks with `npm run mock` once the backend is in.
3. **`qa-playwright`** (after both): adds the auto-stub to `board.spec.js`, writes `settings.spec.js`, runs `npm run test:ui`, then the `ipad-check` MCP pass (sheet at 1180 and 1366, dark; portrait sanity).
4. **Fix loop:** issues go back to the owning agent, then QA re-checks.
5. **Main session:** verify, `/code-review`, close out.

## Test plan → acceptance checks

**UI test isolation:** a test fixture routes `/api/settings` in every spec to an in-test fake store (per page), so parallel specs never see each other's settings. One spec talks to the real mock server's in-memory store.

| Acceptance check | How it's proven |
|------------------|-----------------|
| Validation and storage | `settings.test.js` (server): good settings saved and read back; each bad field → 400; unknown key → 400; unknown station → 400; malformed JSON → 400 (not 500); 3 kb body → 413; file missing → `null`; corrupt file → `null` with no file contents logged; atomic write leaves no `.tmp`; two writes at once → the last one wins and the file is valid JSON; mock mode never creates `data/`. |
| Startup and URL rules | `settings.test.js` (public): `parseUrlOverrides` (valid/invalid values, case); every `resolveStartup` branch (local empty, pending, server newer, server older, server unreachable); `effective()` precedence; `localStorage` that throws. `filterPlatforms` by platform and by direction on the EMBR fixture. |
| Long-press opens the panel | Spec: `mouse.down` on the board, `clock.runFor(1500)`, `mouse.up` → `#settings[open]`. A 1 s hold → not open. Hold + move 30 px → not open. Also works in the `unknown` state (`?station=ZZZZ`). |
| Choose a station → board switches within one poll | Open the panel, search "12th", tap `12TH` → within 15 s (fake clock) the station name is "12th St. Oakland City Center" and the empty state shows; the next `/api/departures` request is for `12TH`. A late response for EMBR is ignored. |
| Filter and times | Platform 2 filter → only platform 2's section is rendered. North → only sections whose directions include North. Times 2 → every row has ≤ 2 `.t` cells. No overflow or truncation, at both sizes. |
| Reload → persists | Choose a station, reload → same station (from localStorage). Clear localStorage, reload → station restored from the (stubbed) server copy. The real-server spec: PUT via the panel, then a new context with empty storage loads that station. |
| URL overrides | `?station=MONT&times=2` overrides the saved EMBR without changing storage. Changing a setting in the panel drops the params. |
| Auto-close | Open, `clock.runFor(59 s)` → still open. A tap inside resets the timer. `runFor(60 s)` with no input → closed. |
| No clutter | Screenshot at both sizes with the panel closed: identical layout to Phase 2, no new visible elements. |
| Zero console errors | The existing guard covers every spec. |
| Nothing else broke | `npm test`, `npm run test:ui` (all Phase 2 specs still green). |
| Review | `/code-review` on the phase diff. |

## Risks and open questions
1. **Platform numbers come from live data.** If the chosen platform has no trains right now (late night), the board shows "No scheduled departures" and the panel still lists the saved platform so it can be cleared. The empty-state message gets a hint: "No scheduled departures · Platform 2 only".
2. **The on-screen keyboard** covers about half the screen in landscape. The search field sits at the top of the list column, and the list stays scrollable above the keyboard. Checked in WebKit; the real-iPad check is Phase 5.
3. **Clock skew:** the startup comparison uses only server-assigned `savedAt` values, so a wrong iPad clock can't make an old setting win.
4. **Accidental long-press:** 1.5 s hold, still finger, a single pointer. If it still happens, the 60 s auto-close puts the board back.
5. Still pending (user's step): `npm test` on the Windows desktop. This phase adds the first file writes, so the Windows check matters more now (atomic rename on NTFS).

## Close-out
Add an Outcome section to `docs/phases/PHASE-3.md`, tick the Phase 3 boxes in `docs/PLAN.md`, add decisions to `docs/DECISIONS.md` (long-press anywhere, instant apply, settings precedence and `savedAt` rule, `data/settings.json`, mock keeps settings in memory), update `CLAUDE.md` layout if needed, commit.

## Outcome

Built by `bart-backend` (server) and `board-ui` (front end) in parallel, verified by `qa-playwright` in WebKit at 1180×820, 1366×1024 and portrait.

**Verified:** `npm test` 88/88. `npm run test:ui` 129 passed, 1 skipped (the real-server-store spec runs in one project only, so two workers never share the store), green 3+ runs in a row. Every acceptance row passes. With the sheet closed, the board is pixel-identical to Phase 2 at both sizes (footer masked). Screenshots: `screenshots/phase3-*.png` (git-ignored).

**What changed from the plan:**
1. **Sheet markup lives in a `<template>`** and is cloned into `#settings` on first open. The Phase 2 "no visible controls" spec counts every control in the DOM, so the closed board's DOM stays as it was in Phase 2. The sheet's DOM hooks exist only after the first open.
2. **A panel tap with URL overrides active saves what's shown plus the change** (e.g. `?station=MONT&times=2`, then North → MONT/North/2), then drops the query string. The plan said "show what was saved", which would have made the board jump to another station. A URL `platform`/`dir`, or a URL station different from the saved one, drops the saved filter.
3. **Server details:** all 4 keys are required on PUT; a stored copy that no longer validates reads as `null`; body-parser 4xx statuses pass through (415 → `{ error: "unsupported" }`); the extra `settingsFile` option is for tests.
4. **Station switch aborts the in-flight departures request** (AbortController combined with the 12 s timeout), so only one request is ever in flight.
5. **Station list failure:** "Can't load the station list" plus a "Try again" button; it also retries every 10 s while the sheet is open.
6. **Filter controls:** a 3-column grid (All/North/South, then the Platform buttons).

**QA and code-review fixes** (all covered by specs):
- One tap could send two identical PUTs → a PUT-in-flight guard.
- Out-of-order PUTs could leave the server with an older setting under a newer `savedAt` → one PUT at a time, with changes merged into a follow-up PUT.
- `?station=ZZZZ` plus a panel tap saved the unknown station for good → never saved; a 4xx reverts to the last accepted copy.
- A missed pointerup could disable the long-press for good → multi-touch is decided per event (`isPrimary`), with no long-lived pointer set.
- Settings sync retried only after good departures → it now retries after any answer from our server, plus a 60 s timer.
- `.gitignore` `data/` also matched `server/data/` → now `/data/`.
- The search placeholder contrast is raised to 5.3:1.

**Notes and follow-ups:**
- A settings change made on the server (or another device) reaches the iPad only on the next page load. Phase 5's version check and nightly reload cover this.
- Real finger touch, `pointercancel` under Guided Access, and the on-screen keyboard over the sheet still need the real-iPad check (Phase 5).
- QA's interactive MCP pass ran in Chromium; WebKit coverage comes from the specs and the pixel comparison.
- `--repeat-each` on the full suite breaks the real-server spec's isolation (its repeats share the store). Normal runs are fine.
- Light theme is not checked (Phase 4).

**Still open (user):** `npm test` on the Windows desktop. It matters more now, because this phase adds the first file writes (atomic rename on NTFS).
