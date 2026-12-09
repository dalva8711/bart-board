# Phase 6: Useful extras (still clutter-free)

**Status:** Built and verified 2026-12-08.

**Owner:** `bart-backend` + `board-ui` · **Verified by:** `qa-playwright`

## Context
The board shows departures and nothing else. Phase 6 adds the extras from PLAN.md without breaking
the no-clutter rule: a service-advisory banner (auto-hidden when there's nothing to say), delay and
cancellation styling (shows only when BART reports it), and three opt-in extras that are off by default:
an elevator-outage line, a bike icon per row, and a walk-time "Leave now" cue. Rule 5 still applies:
everything shown comes straight from BART, and old data is hidden rather than shown as current.

## Design decisions (from your answers)
1. **Delays:** a delayed time turns amber with a small `+N` after it (`delayMinutes`), **only at ≥ 2 min**,
   so routine 1-minute jitter doesn't paint the board. BART's `minutes` already include the delay and
   are never changed. **Cancelled:** struck through and dimmed. Always on, since it's auto-hidden.
2. **Advisories (`bsa`):** a slim banner inside the header, **on by default but auto-hidden**: it shows only
   when there's an active advisory that is BART-wide (`station` is `BART`/empty) or names this station.
   Several advisories → **one at a time, switching every 15 s**, no animation, with a small `1/2`.
   Text ≤ 2 lines (clipped with an ellipsis). "No delays reported." counts as no advisory. If the
   advisories haven't refreshed for 10 min, the banner hides (an old advisory is never shown as current).
   It can be turned off in settings.
3. **Elevator outages (`elev`):** **off by default**. When on, a small line in the footer area shows only
   when BART lists an outage at the selected station.
4. **Bike icon:** **off by default**. When on, a tiny bike icon on each row whose next train allows bikes
   (as written in PLAN.md).
5. **Walk time:** **off by default** (0). It's set in settings with **−/+ buttons in 1-minute steps (0–30, 0 =
   Off)**, with no keyboard. Departure minutes are **never adjusted and no train is hidden.** A row shows
   a small, clearly visible **"Leave now"** when one of its non-cancelled trains is `walk` to `walk + 1` min
   away (e.g. walk 5 → a train at 5 or 6 min). "Leaving" trains never trigger it.

## Step 0 (me, right after approval)
- Copy this plan to `docs/phases/PHASE-6.md`.
- **Capture real fixtures** (`curl` to `bsa.aspx?cmd=bsa`, `cmd=elev` with the key from `.env`. The
  auto-mode classifier blocked this in plan mode, so I'll ask you to approve or run it). Save
  `tests/fixtures/elev.json` and, if BART has no advisory right now, `bsa-none.json`. Anything I can't
  capture live gets hand-made from the documented shape and labeled as hand-made (like `etd-empty.json`).
  Then I check for the key in the files. **If the `elev` text format can't be matched to a station reliably,
  I stop and update this plan before building the elevator part.**

**Step 0 result (2026-12-08):** `tests/fixtures/elev.json` is real. Its text is
`"There are 2 elevators out of service at this time: DUBL: Station; MCAR: Station - Richmond/Bay Point"`, so
outages are `;`-separated `ABBR: location` items. Matching uses the abbreviation, and the plan holds.
BART still has the same single advisory as `bsa.json`, so `tests/fixtures/bsa-none.json` is **hand-made**
from the documented "No delays reported." shape.

## Contracts
**Server (new, read-only):**
- `GET /api/advisories` → `{ advisories: [{ id, station, type, text, posted }], updatedAt, serverTime, stale }`.
  `text` = trimmed `description` CDATA. `[]` for "No delays reported." or no `bsa`. Cache 60 s
  (coalesced, last-good fallback, 60 s failure backoff, via `createCache`). `502 upstream_unavailable`
  if there's no earlier data.
- `GET /api/elevators` → `{ outages: [{ station: "EMBR"|null, text }], updatedAt, serverTime, stale }`.
  The server matches outage text to station abbrs using the station list (`getStations()`). Cache 5 min.
- `createClient` gains `fetchAdvisories()` / `fetchElevators()`. Sources gain `bsa()` / `elev()`
  (`mockSource` reads `bsa.json` / `elev.json`). Both endpoints go through `tracked()` for `/api/health`.
- `/api/departures` is unchanged (it already sends `delayMinutes`, `cancelled`, `bikes`).

**Settings:** a new **optional** key `extras: { advisories: true, elevators: false, bikes: false, walkMin: 0 }`.
A missing key → defaults (the storage key stays v1, same as `theme` in Phase 4). If present it's validated
strictly (booleans; `walkMin` integer 0–30). `effective()` passes it through.

**Front-end model (pure, `public/model.js` + new `public/extras.js`):**
- `buildRows` times become `{ minutes, leaving, delayMinutes, cancelled }`. The row gains `bikes` (its first
  train's flag).
- `delayLabel(t)` → `"+N"` when `delayMinutes ≥ 2` and not cancelled, else `null`.
- `leaveNow(row, walkMin)` → boolean (walk window rule above; `false` when `walkMin` is 0).
- `relevantAdvisories(list, abbr)`, `advisoryIndex(count, now)` (15 s rotation), `stationOutages(outages, abbr)`.

**DOM:** `.t.is-delayed` + child `span.late` ("+4"), `.t.is-cancelled`, `span.bike` (SVG, `aria-label`),
`span.leave` ("Leave now"), `#advisory` (inside `#header`, `role="status"`, hidden when empty),
`#elevator` (by the footer, hidden when empty). All API text goes through `textContent`.

## Files
| Owner | Files |
|-------|-------|
| `bart-backend` | `server/bart-client.js`, `server/sources.js`, `server/normalize.js` (`normalizeAdvisories`, `normalizeElevators`), `server/app.js` (2 routes, 2 caches), `tests/server/{normalize,api,client}.test.js` |
| `board-ui` | `public/model.js`, `public/extras.js` (new, pure), `public/settings.js` (`extras` key), `public/board.js` (rendering, advisory/elevator polling: 60 s / 5 min, only when enabled; refit when the banner or footer line changes height), `public/panel.js` + `index.html` template ("Extras" group: Advisories Off/On, Elevator outages Off/On, Bike icon Off/On, Walk time − N min +), `public/styles.css`, `tests/public/{model,settings,extras}.test.js` |
| `qa-playwright` | `tests/ui/extras.spec.js` (new), `tests/ui/helpers.js` (advisory/elevator route helpers), updates to existing specs only where `.t` text now includes `+N` |
| me | fixtures (Step 0), `docs/DECISIONS.md` (decisions 1–5 and the `extras` key), `.claude/skills/bart-api/SKILL.md` (new endpoints and `bsa`/`elev` quirks), PLAN.md ticks |

## Agents and order
1. Step 0 (me): fixtures + copy plan.
2. **In parallel:** `bart-backend` (server and tests) and `board-ui` (front end and tests). The contracts above are fixed.
3. **`qa-playwright`:** writes `extras.spec.js`, runs the `ipad-check` pass at 1180×820 and 1366×1024, light and dark.
4. `npm test`, `npm run test:ui`, `/code-review`, fix, then close out (Outcome section, tick PLAN boxes, commit).

## Test plan
- **Server:** the `bsa` fixture → 1 advisory. "No delays reported." / missing `bsa` / a single object (not an array) → handled.
  BART error body → error. `elev` matched to station abbrs. Routes: caching, coalescing, stale after a failure,
  502 with no earlier data, no key in any response.
- **Public units:** `delayLabel` threshold (1 → null, 2 → "+2", cancelled → null); `leaveNow` window edges
  (walk−1, walk, walk+1, walk+2, Leaving, cancelled, walk 0); `relevantAdvisories` station matching; rotation
  index; `extras` validation (missing → defaults, bad types/range → reject, old records still load).
- **UI (WebKit, mock 8181, `page.route` + `page.clock`):** the advisory fixture shows the banner and the
  no-advisory fixture shows nothing (**PLAN acceptance**); turning advisories off hides it; two advisories
  rotate at 15 s; advisory failures for > 10 min hide it. Delay amber + `+N`, cancelled strike-through.
  Bike icons absent by default, present when on. Walk-time stepper saves and "Leave now" appears only in the window.
  Elevator line absent by default, shown when on with an outage at this station. Fit: no clipping or overlap
  with the banner at both sizes. Screenshots confirm the board still looks uncluttered.

## Risks / questions
- **`elev` format:** the outage text is free text naming stations. Matching it to abbrs may be fragile. Step 0
  checks real data first, and the plan is updated if needed.
- **Existing tests:** the EMBR fixture has a 6-min delay, so one time now shows `+6`. Specs that assert the exact
  `.t` text need a small update (qa-playwright, tests only).
- `npm run mock` shows the real advisory banner by default (`bsa.json` has one). That's intended, as a demo of the feature.
- Context7: no new library APIs (Express routes and Playwright `page.route`/`page.clock` are already in use).
  I'll check docs again only if an agent reaches for something new.

## Outcome (2026-12-08)
- **Built as planned**, with two endpoints (`/api/advisories`, `/api/elevators`), `public/extras.js` (pure), delay/cancel styling,
  the rotating advisory banner, the opt-in elevator line, bike icon and "Leave now" cue, and an "Extras" group in the settings sheet.
- **Fixtures:** `elev.json` is real (outages are `ABBR: location` items, so matching uses the abbreviation). `bsa-none.json` is hand-made
  (BART had an active advisory at capture time).
- **Small deviations (accepted):** the elevator line is plural with ≥ 2 outages. A missing advisory `station` counts as BART-wide. A rotating
  banner keeps a 2-line height so the board doesn't refit every 15 s. An outage whose abbreviation isn't in the station list keeps its full text.
- **QA bugs fixed:**
  - (1) a 7th "Leave now" column squeezed destinations to 3 lines, split "Pleasanton" mid-word and trimmed a train. The cue now
    goes in the cars cell. `.dest` no longer breaks mid-word, and `fitsHorizontally` checks that names fit.
  - (2) a 1 px clip under the banner. `fitsVertically` now checks section bottoms.
  - Also: the board refits in the same task when a notice changes; `#elevator` wraps to 2 lines; the Extras heading is styled like Show and Theme.
- **`/code-review` fixes:**
  - The elevator poll went from 5 to 2 min, because with the 5-min server TTL the line could hide during normal operation.
  - The extras feeds no longer touch `/api/health` `upstream`.
  - Stale notices show "· as of …".
  - The bike icon is tied to the last word (`span.dest-tail`), so it can't wrap alone or force mid-word splits.
- **Tests:** `npm test` 165 pass. `npm run test:ui` 310 pass (new `tests/ui/extras.spec.js`, 35 tests × 2 sizes), three full runs in a row.
  Existing specs changed: `helpers.js` `DEFAULTS` gains `extras`. Layout-exact board/settings specs route advisories to none, and the
  layout with the banner is covered in `extras.spec.js` (a paused `page.clock` stops the rAF refit). The theme spec "no clutter" allows `#foot`.
- **Known trade-offs:**
  - With bikes on, a crowded board may land at the floor scale (≈ 2.04 vs 2.14 vw), since the icon needs real width. Nothing is trimmed.
  - One run saw a WebKit "ResizeObserver loop completed with undelivered notifications" warning. It didn't recur in 3 full runs plus 20 targeted repeats.
  - If trimming removes the only "Leave now" row, nothing visible remains of it (harmless).
