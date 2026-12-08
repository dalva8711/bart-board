# Phase 2: The board (core UI)

**Status:** Built and verified (2026-12-07). Real-iPad check is Phase 5.
**Owner:** `board-ui` · **Verified by:** `qa-playwright`
**Goal:** replace the placeholder page with the real full-screen departure board. It reads `/api/departures/:abbr`, shows clear loading, empty and stale/offline states, and fits both iPad Air landscape sizes with no scrolling.

## Context / what I checked (2026-12-07)

| Check | Result |
|-------|--------|
| Current UI | `public/index.html` is a placeholder (inline CSS, "BART Board" heading). No JS. |
| API (Phase 1) | `GET /api/departures/:abbr` returns `station`, `updatedAt`, `serverTime`, `stale`, and `platforms[]`. Each platform has `{ platform, directions[], departures[] }`, with **one departure per train** (not grouped by destination). Errors: `404 unknown_station`, `502 upstream_unavailable`. |
| Mock data | EMBR fixture: 2 platforms, 5 destinations, 2–3 trains each, some `delayed`, **no `Leaving` train**. Any other valid station gives `platforms: []`. |
| Longest names | Station: "San Francisco International Airport (SFO)". Destination: "Berryessa/North San Jose" (not in the fixture). |
| Tests | `tests/ui/smoke.spec.js` checks the placeholder heading, so it will be replaced. Playwright runs WebKit on 8181 against `--mock` at 1180×820 and 1366×1024. |
| Playwright (Context7) | `page.clock.install / runFor / fastForward` controls `setTimeout` and `Date`, so poll timing and the 3/10-minute thresholds can be tested without waiting. `page.route` with `route.fulfill({ json })` or `route.abort()` stubs or blocks `/api/*`. |
| Server changes | **None needed.** |

## Decisions made with the user
- Default station: **EMBR** (`?station=XXXX` overrides it).
- Old data: **amber after 1 min, red when the server is unreachable, times dimmed after 3 min, replaced by "No live data · last update 9:41 PM" after 10 min.**

## Scope
**In:** every Phase 2 item in PLAN.md.
**Deferred:**
- Light theme and auto theme (Phase 4). Phase 2 ships dark tokens only, built as CSS custom properties so Phase 4 just adds a second set. The light-theme cells in `ipad-check` are N/A this phase.
- Bike icon: the flag is true for nearly every train, so it adds clutter without telling you anything. Moved to Phase 6 as an optional extra.
- Delay and cancellation styling (Phase 6).
- Reconnect backoff, wake lock, nightly reload (Phase 5).
- Settings and long-press (Phase 3).
- Counting minutes down locally between polls: never (rule 5).

## Files

```
public/index.html        Markup: header (station name, clock), main#board, footer#status, portrait
                         "rotate" message. Loads styles.css and board.js (type=module). Title stays "BART Board".
public/styles.css        Dark token set (custom properties), fluid type with clamp()/vw, grid layout,
                         state styles (body[data-state]), dim class, portrait media query, tabular-nums.
public/model.js          Pure functions, no DOM (so node --test can import them):
                           buildRows(platforms, timesPerRow=3), formatTime(dep), safeColor(hex),
                           dataAgeMs(payload, receivedAt, now), freshness({ageMs, stale, reachable}),
                           formatAge(ms), formatClock(date).
public/board.js          DOM: polling loop, render, fit-to-screen, 1 s clock and footer tick, state machine.
tests/public/model.test.js   Unit tests for model.js (node --test).
tests/ui/board.spec.js   Playwright specs (replaces smoke.spec.js, which is deleted).
package.json             "test": node --test "tests/server/**/*.test.js" "tests/public/**/*.test.js"
CLAUDE.md                Layout + agents table: tests/public/ is owned by board-ui.
```

## Contracts

### Rows (from `buildRows`)
One row per **platform + destination + line color** (one destination can be served by two lines):
```js
{ platform: 2, directions: ["North"], rows: [
  { destination: "Dublin/Pleasanton", color: "#00aeef" /* or null if invalid */,
    times: [{ minutes: 3, leaving: false }, { minutes: 20, leaving: false }, { minutes: 44, leaving: false }],
    cars: 6 /* next train's cars, null if unknown */ } ] }
```
- Rows are sorted by their first train. Platforms are sorted by number. `times` holds the soonest `timesPerRow` trains (3).
- `formatTime`: `leaving` gives "Leaving", otherwise "3 min". Times come straight from the payload and are never adjusted.
- `safeColor` accepts only `^#[0-9a-f]{6}$`, otherwise `null` (gray bar). All API text is rendered with `textContent`, never `innerHTML`.

### Data age and freshness
- `ageMs = (serverTime − updatedAt) + (now − receivedAt)`, where `receivedAt` is the client clock when the response arrived. This works even if the iPad clock is off.
- Freshness drives `footer[data-freshness]`:
  - `fresh`: last poll OK, `stale: false`, age < 60 s. Muted text: "Updated 12 s ago".
  - `stale` (amber): `stale: true`, or age ≥ 60 s. Text: "Updated 2 min ago · BART not responding".
  - `offline` (red): the last request to our server failed (network error or timeout). Text: "Offline · last update 9:41 PM".
- age ≥ 3 min: `#board.is-dim` (reduced opacity).
- age ≥ 10 min: board replaced by "No live data · last update 9:41 PM" (`data-state="nodata"`).

### Page states (`body[data-state]`)
| State | When | Shows |
|-------|------|-------|
| `loading` | before the first response | "Loading departures…" |
| `board` | data with ≥ 1 departure | header, platform sections, footer |
| `empty` | `platforms: []` | header + "No scheduled departures" + footer |
| `nodata` | data older than 10 min | header + "No live data · last update …" + footer |
| `waiting` | no data yet, and a 502 or network error | "Waiting for BART…" or "Can't reach the board server". Polling continues. |
| `unknown` | 404 `unknown_station` | "Unknown station "XXXX"". Polling stops. |

### Polling and timers
- Station: `?station=` (upper-cased, must match `^[A-Z0-9]{4}$`, otherwise `unknown`). Default `EMBR`.
- A `setTimeout` chain every **15 s** (never overlapping), fetch timeout **12 s** (`AbortSignal.timeout`; the server's worst case is about 10.5 s). Also polls once when the page becomes visible again.
- One 1 s interval updates the clock (iPad local time, `America/Los_Angeles`, e.g. "9:41 PM") and the footer age and thresholds. It never changes train minutes.

### Layout
- Header: station name (large, left; long names wrap or shrink, never truncate) and clock (right).
- Body: 1–2 platforms are stacked full width. 3+ platforms flow into 2 columns. Each section has a small muted heading ("Platform 2 · North"). Row grid: `[color bar] [destination 1fr] [times] [cars]`. The first time is large and the next ones smaller. Cars show as "6 car".
- Fit-to-screen (**revised 2026-12-07 after QA**, approved by the user: "scale, wrap, then trim"). After each render (and on resize):
  1. **Scale:** start from a large type scale and step it down until `#board` fits vertically, but never below a readable floor (destination text ≈ 24 px at 1180×820). Quiet stations get bigger type and fill the screen.
  2. **Wrap:** a destination too wide for its column may wrap onto at most 2 lines, preferably at "/" (`text-wrap: balance`). Names are still never truncated or ellipsized. Horizontal overflow never triggers row removal.
  3. **Trim:** only once the floor is reached and the board is still too tall, remove the row with the latest first train from the platform with the most rows, never a platform's last row.
  - *Why revised:* real names like "Pleasant Hill/Contra Costa Centre" and "Warm Springs/South Fremont" are longer than the column the original `nowrap` rule was sized for. The page removed 6 of 16 rows that would have fit, and dense layouts went down to ~14 px text.
- Portrait (`@media (orientation: portrait)`): the board is hidden and "Rotate the iPad to landscape" is shown.
- No visible controls. `html, body { overflow: hidden }`.

## Agents and order
1. **Main session:** save this plan as `docs/phases/PHASE-2.md`. Update the `package.json` test script and `CLAUDE.md` (tiny, nobody owns these).
2. **`board-ui`:** `model.js` + `tests/public/model.test.js` first (`npm test` must pass), then `index.html`, `styles.css`, `board.js`. Smoke-checks the page with `npm run mock` before reporting.
3. **`qa-playwright`** (after step 2, since it needs the DOM hooks above): writes `tests/ui/board.spec.js`, deletes `smoke.spec.js`, runs `npm run test:ui`, then does the `ipad-check` MCP pass (dark at 1180 and 1366, portrait sanity, failure simulation).
4. **Fix loop:** QA issues go back to `board-ui`, then QA re-checks.
5. **Main session:** verify (below), close out.

## Test plan → acceptance checks

| Acceptance check | How it's proven |
|------------------|-----------------|
| Grouping, formatting, freshness math | `model.test.js`: EMBR fixture through `normalizeEtd` then `buildRows` gives 2 platforms and 5 rows in the right order with the right times. `Leaving`, cap at 3 times, two lines to one destination, `safeColor` rejects `red;x:y`, freshness at 59/60 s, 3/10 min, offline wins, age correct with a skewed client clock. |
| Renders at both iPad sizes, no overflow or truncation | Spec (both projects): default `/` shows "Embarcadero", 2 sections, 5 rows. `document.scrollingElement.scrollHeight ≤ innerHeight`; every destination has `scrollWidth ≤ clientWidth`. Plus MCP screenshots `phase2-board-{1180,1366}-dark.png`. |
| Stress layout | Spec stubs `/api/departures/*` (test-only data) with 4 platforms, 14 destinations including "Berryessa/North San Jose" and a `Leaving` train. Checks: no overflow, no truncation, "Leaving" shown, rows trimmed, 2-column layout. |
| Empty/night state | `?station=12TH` (mock gives `etd-empty`) shows "No scheduled departures". |
| Unknown station | `?station=ZZZZ` shows the unknown-station message, and no more polls happen after it. |
| Stale/offline within one poll | `page.clock` + `route.abort()` on `/api/departures/*` → after `runFor(15 s)` the footer is `data-freshness="offline"`. Stubbed `stale: true` gives `stale` (amber). |
| Dim and hide thresholds | Abort, then `fastForward` 3 min → `#board.is-dim`. 10 min → `data-state="nodata"`. Un-block → back to `board` on the next poll. |
| Poll rate | Count `/api/departures` requests over `runFor(60 s)` → 4 (not faster). |
| Portrait | 820×1180 → rotate message visible, board hidden. |
| Zero console errors | Collected in every spec. Only the abort specs ignore the browser's own "Failed to load resource" line for the blocked URL. |
| Nothing else broke | `npm test` (server + public) and `npm run test:ui` pass. |
| Review | `/code-review` on the phase diff. |

## Risks and open questions
1. **Mock data is thin.** Only EMBR has trains and none are `Leaving`, so dense layouts are proven with Playwright route stubs. Those stubs live only in tests; the app never invents data.
2. **Playwright MCP browser may be Chromium**, while `npm run test:ui` runs WebKit. Layout assertions live in the WebKit specs. The real-iPad check is still Phase 5.
3. **No light theme until Phase 4.** The `ipad-check` light cells are skipped this phase.
4. **Fit-to-screen trims destinations at busy stations** (e.g. MacArthur, 4 platforms). The soonest trains always stay. Phase 3's "2 or 3 times" setting and platform filter reduce how often this happens.
5. Still pending from earlier phases (user's step): `npm test` on the Windows desktop, and the live-BART / Wi-Fi-off checks from Phase 1.

## Close-out
Add an Outcome section to `docs/phases/PHASE-2.md`, tick the Phase 2 boxes in `docs/PLAN.md` (and note the bike icon moving to Phase 6), add decisions (default EMBR, the old-data thresholds, bike icon deferred) to `docs/DECISIONS.md`, commit.


## Outcome

Built by `board-ui`, verified by `qa-playwright` in WebKit at 1180×820, 1366×1024 and portrait 820×1180.

**Verified:** `npm test` 51/51 (server + `tests/public/model.test.js`), `npm run test:ui` 52/52 (green on 4+ runs in a row), `/code-review` findings all fixed with specs. Every acceptance row in the test plan passes. Screenshots: `screenshots/phase2-*.png` (git-ignored).

**What changed from the plan:**
1. **Fit-to-screen revised** (user-approved after QA): scale, then wrap, then trim (see the Layout section). The original `nowrap` rule made the page remove rows that would have fit when names like "Pleasant Hill/Contra Costa Centre" appeared. Now:
   - Type scales between a floor (destination ≈ 24 px at 1180) and a ceiling (5.2vw). Embarcadero's destinations are about 57/66 px and fill 93%/84% of the board.
   - Only names that don't fit on one line at the floor may wrap, to at most 2 lines and preferably at "/".
   - The station name follows the same scale and is never smaller than the destinations.
2. **Poll scheduling:** the next 15 s poll is armed when a request starts, not when it ends. Requests still never overlap (the 12 s timeout always ends one first). This keeps the cadence steady.
3. **Extra DOM hooks:** `#board[data-layout]` and `#board[data-trimmed]`, used by the specs.

**Code review fixes** (2 important, 4 nits, all fixed and covered by specs):
- Refit when the header height changes (ResizeObserver; the clock going 9:59 → 10:00 can wrap a long station name).
- Trim from the platform that is actually tallest in its grid row, not the one with the most rows.
- A body-read timeout counts as offline.
- Becoming visible only polls if ≥ 15 s have passed since the last request.
- An empty `?station=` gives EMBR.
- The title assertion was restored.

**Notes and follow-ups:**
- Uses `Map.groupBy` (Safari 17.4+), which is fine for iOS 27.
- For the first 3 minutes, offline only shows as the red footer line. Judge on the real iPad in Phase 5.
- In dense 2-column layouts, the platform headings and car labels sit at about 16–17 px: readable up close only, which suits tertiary information.
- No spec yet for a response body that stalls after the headers (the fix is in, the spec isn't).
- WebKit logs "Failed to load resource" for 404/502/aborted `/api/departures` requests. The specs allow only that line.

**Still open (user):** `npm test` on the Windows desktop, and the live-BART / Wi-Fi-off checks from Phase 1.
