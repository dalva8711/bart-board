# BART Platform Board — Project Plan

A live-updating BART departure board hosted on **Vercel** and displayed full-screen on a spare iPad
locked in **Guided Access** mode.

---

## Goals

| Goal | What it means |
|------|---------------|
| **No clutter** | The board shows departures and nothing else by default. No visible buttons, menus, or chrome. Settings are hidden behind a deliberate gesture. |
| **Live BART data** | Real-time departure estimates from the official BART API, refreshed automatically. |
| **Station choice** | Pick any BART station (and optionally a platform/direction) to display. |
| **Dark / Light / Auto** | Manual theme, or automatic switching at set times of day (or sunrise/sunset). |
| **Kiosk-grade reliability** | Runs for weeks unattended: recovers from network blips, never shows a blank screen, survives server restarts. |

## Non-goals (for now)

- Trip planning, fares, maps.
- User accounts or a write API. The board is on a public URL, but it's read-only: health, stations and departures. Settings live on the iPad. *(Was LAN-only until the Vercel prep, 2026-12-08.)*
- Native iPad app. It is a web page in Safari (optionally added to the Home Screen).

---

## Architecture

```
┌──────────────────────┐       HTTPS        ┌────────────────────────────────┐       HTTPS        ┌───────────────┐
│ iPad (Safari,        │  GET /, /api/...   │ Vercel                         │  etd / stns / bsa  │ api.bart.gov  │
│ Guided Access)       │ ─────────────────▶ │  • CDN serves public/ as-is    │ ─────────────────▶ │ (BART legacy  │
│                      │ ◀───────────────── │  • Express function (/api/*):  │ ◀───────────────── │  API, JSON)   │
│ static HTML/CSS/JS   │  normalized JSON   │    proxies + caches BART,      │                    └───────────────┘
│ settings in          │                    │    holds the API key (env var) │
│ localStorage         │                    └────────────────────────────────┘
└──────────────────────┘
```

Locally, `npm run dev` runs the same Express app (`server/index.js`), which also serves `public/`.
On Vercel, the root `index.js` default-exports the app and `vercel.json` sets the region and static headers.

**Why a small server instead of calling BART from the iPad directly?**

- Keeps the API key off the client (`.env` locally, a Vercel environment variable in production).
- One cached upstream request serves every screen (we can add a 2nd display later for free).
- Normalizes BART's quirky JSON (e.g. `"minutes": "Leaving"`, single objects vs. arrays) into a clean shape the UI can trust.
- The server can keep serving the last good data (marked stale) if BART hiccups.

### Tech choices

| Layer | Choice | Reason |
|-------|--------|--------|
| Server | **Node.js** (already installed, v26) + **Express** (or Fastify) | Tiny, well-known, easy to run as a service. |
| Frontend | **Vanilla HTML + CSS + JS, no build step** | A display board doesn't need a framework. No bundler means fewer things to break and easy edits. |
| Styling | CSS custom properties for theming | Dark/light is just swapping a token set. |
| Tests | **Node test runner** (`node --test`) for server logic, **Playwright** for UI | Playwright MCP is used interactively by agents; Playwright test scripts make it repeatable. |
| Hosting | **Vercel** (Express zero-config, Fluid compute, region `sfo1`) | No home machine to keep awake, patched and reachable. Deploys on push to `main`. *(Replaced the Windows/NSSM plan, 2026-12-08.)* |

### Target environment (decided)

| Item | Decision | Impact |
|------|----------|--------|
| **Display** | iPad Air, **iOS 27**, **landscape** | Modern Safari, so no old-browser workarounds needed: modern JS/CSS (`:has()`, nesting, container queries, Screen Wake Lock) is fine. The layout is built for landscape only. Primary test viewport is **1180×820** (11" Air), with **1366×1024** (13" Air) as a second size. |
| **Server host** | **Vercel** *(was a Windows desktop until 2026-12-08)* | No permanent disk, so the server keeps no files. `express.static` is ignored there (the CDN serves `public/`). npm scripts stay plain `node …`. |
| **Dev machine** | This Mac | Build and test here, then push to `main` and Vercel deploys it (from Phase 7). |
| **Theme default** | **Auto: dark from sunset to sunrise** | Sunrise and sunset are worked out locally from the selected station's coordinates. |
| **Default station** | *TBD* | Picked on first launch in the settings panel. |

### BART API

- Base: `https://api.bart.gov/api/` — always request `json=y`.
- Endpoints we use:
  - `etd.aspx?cmd=etd&orig=<STN>` — real-time departures (`plat=` and `dir=n|s` filters available).
  - `stn.aspx?cmd=stns` — station list (abbreviation, name, location). Cache for 24h.
  - `bsa.aspx?cmd=bsa` — service advisories (Phase 6).
  - `bsa.aspx?cmd=elev` — elevator status (optional, Phase 6).
- Key: BART publishes a shared public key for testing; register a personal key at
  bart.gov/schedules/developers and store it in `.env` as `BART_API_KEY`.
- Polling: server fetches ETDs at most every **~20–30 s per station**; the client polls the
  server every ~15 s. BART updates estimates roughly every 30 s, so faster polling buys nothing.

---

## Agents & skills

Building is split across a few focused subagents (defined in `.claude/agents/`) so each one has a
narrow job and a clear definition of done. The main session acts as the coordinator: it hands out
a phase's tasks, reviews the results, and runs the phase's acceptance checks.

### Subagents (created in Phase 0)

| Agent | Responsibility | Tools it needs |
|-------|----------------|----------------|
| **`bart-backend`** | Node server, BART API client, caching, normalization, error handling, server unit tests. | Read/Edit/Write, Bash, Context7 (Express/Node docs) |
| **`board-ui`** | HTML/CSS/JS for the board, settings panel, themes, layout at iPad resolutions, old-Safari compatibility. | Read/Edit/Write, Bash, Context7 |
| **`qa-playwright`** | Drives the running app with **Playwright MCP** at iPad viewports (portrait + landscape, light + dark), takes screenshots, checks console errors, simulates API failures, writes/updates Playwright test scripts. Reports findings, does not fix them. | Playwright MCP tools, Read, Bash |

Review: after each phase, run the built-in `/code-review` on the phase's diff before moving on.

### Project skills (created in Phase 0, in `.claude/skills/`)

| Skill | What it encodes |
|-------|-----------------|
| **`run-board`** | How to start/stop the dev server, which port, how to tail logs, how to point it at mock data. Used by every agent so nobody guesses. |
| **`bart-api`** | Endpoint reference, response shapes (with saved sample JSON in `tests/fixtures/`), known quirks (`"Leaving"`, empty `etd` at night, single-object-vs-array), rate-limit etiquette. |
| **`ipad-check`** | The standard Playwright MCP visual pass: landscape viewports to test (1180×820 primary, 1366×1024 secondary), using WebKit (the same engine as Safari), both themes, screenshot naming, what to look for (overflow, truncation, contrast, console errors). |

### Other tooling

- **Playwright MCP** — interactive navigation, screenshots, console + network inspection, `browser_emulate_media` for `prefers-color-scheme`, `browser_resize` for iPad sizes.
- **Context7** — current docs for Express/Node/Playwright before writing code against them.
- **Git** — init in Phase 0, one commit (or more) per phase so any phase can be rolled back.

---

## Phases

Each phase ends with **acceptance checks**. A phase is done only when they all pass, including a
Playwright MCP pass by `qa-playwright` for any phase that touches the UI.

### Rule: plan before every phase

**Claude never starts building a phase without a plan you've approved, and that includes Phase 0.**
Every phase goes through this cycle:

1. **Plan** (plan mode, so no code changes happen)
   - Re-read this file, `CLAUDE.md`, `docs/DECISIONS.md` and the notes from the previous phase.
   - Look at the current code to see what already exists and what this phase changes.
   - Look up current docs (Context7) for any library the phase uses.
   - Write `docs/phases/PHASE-<N>.md` covering:
     - **Scope:** which checklist items are in and which are deferred
     - **Files:** the files to create or change
     - **Agents:** which agent does which task, and in what order (what runs in parallel, what depends on what)
     - **Data shapes and contracts:** any API shapes or interfaces this phase adds or changes
     - **Test plan:** the unit tests plus the Playwright MCP steps that prove each acceptance check
     - **Risks and open questions:** anything that needs your decision
2. **Approve:** Claude shows you the phase plan and waits. Any open questions get answered here. No code is written until you approve.
3. **Build:** the agents carry out the approved plan. If the plan turns out to be wrong partway through, Claude stops, updates `PHASE-<N>.md` and checks with you before going in a different direction.
4. **Verify:** run unit tests, the `qa-playwright` pass and `/code-review`, then confirm every acceptance check.
5. **Close out:** add a short **Outcome** section to `PHASE-<N>.md` (what was done, what changed from the plan, follow-ups), tick the boxes in this file, and commit.

### Phase 0 — Setup & tooling

**Goal:** a ready workspace where agents can build, run, and test without guessing.

- [x] `git init`, `.gitignore` (`node_modules/`, `.env`, `test-results/`, screenshots).
- [x] `package.json` with scripts: `dev`, `start`, `test`, `test:ui`.
- [x] Folder layout:
  ```
  server/          # Node server + BART client
  public/          # index.html, styles, board.js (served as-is)
  tests/
    server/        # node --test unit tests
    ui/            # Playwright specs
    fixtures/      # saved BART JSON responses (normal, night/empty, error, advisory)
  docs/            # PLAN.md, decisions, run-book
  .claude/agents/  # subagent definitions
  .claude/skills/  # project skills
  ```
- [x] `.env.example` with `BART_API_KEY`, `PORT`, `HOST`.
- [x] Get a BART API key; confirm `etd` and `stns` calls work with `curl`; save real responses as fixtures (one daytime, one late night when trains are sparse). *(using public key; late-night fixture is hand-made until a real one is captured after ~1am)*
- [x] Record the target environment (iPad Air / iOS 27 / landscape, Windows host) in `docs/DECISIONS.md`.
- [x] Write `CLAUDE.md`: project purpose, the "no clutter" rule, landscape-only iPad target, "must run on Windows and macOS" (cross-platform scripts and paths), how to run, how to test, "never commit `.env`", and the **plan-before-every-phase rule** (see "Rule: plan before every phase" above) so it applies in every session.
- [x] ~~Install Node LTS + Git on the Windows desktop now, so cross-platform problems show up early instead of in Phase 7.~~ *(obsolete: hosting moved to Vercel)*
- [x] Create the subagents (`bart-backend`, `board-ui`, `qa-playwright`) and skills (`run-board`, `bart-api`, `ipad-check`).
- [x] Verify Playwright MCP works: open a placeholder page, resize to iPad, take a screenshot.
- [x] Add a `/fewer-permission-prompts`-style allowlist for the common read-only commands so agents run smoothly.

**Acceptance:** `npm run dev` serves a placeholder page; Playwright MCP screenshots it at 1180×820;
`curl` to BART with the key returns JSON; agents and skills are listed and load.

---

### Phase 1 — BART data service (backend)

**Owner:** `bart-backend`

- [x] BART client module: `getDepartures(station)`, `getStations()`, with timeouts (~5 s) and retries with backoff.
- [x] Normalize to a stable shape, e.g.:
  ```json
  {
    "station": { "abbr": "MONT", "name": "Montgomery St." },
    "updatedAt": "2026-12-07T20:45:10-08:00",
    "stale": false,
    "platforms": [
      {
        "platform": "2",
        "direction": "South",
        "departures": [
          { "destination": "Daly City", "minutes": 0, "leaving": true,
            "cars": 10, "line": "YELLOW", "color": "#ffff33",
            "bikes": true, "delayed": false, "cancelled": false }
        ]
      }
    ]
  }
  ```
  - `"Leaving"` → `minutes: 0, leaving: true`; numbers as numbers; departures sorted by time; arrays always arrays.
- [x] In-memory cache per station (TTL ~20 s) + request coalescing (two clients asking at once → one upstream call).
- [x] On upstream failure, serve last good payload with `stale: true` and its original `updatedAt`.
- [x] Endpoints: `GET /api/stations`, `GET /api/departures/:abbr`, `GET /api/health`.
- [x] Validate station abbreviations against the station list (no arbitrary strings to upstream).
- [x] `MOCK=1` mode that serves fixtures, for offline dev and deterministic UI tests.
- [x] Unit tests for normalization (all fixtures), caching, stale fallback, bad input.

**Acceptance:** all unit tests pass; `curl /api/departures/EMBR` returns normalized JSON; killing
network access returns `stale: true` instead of an error.

---

### Phase 2 — The board (core UI)

**Owner:** `board-ui` · **Verified by:** `qa-playwright`

- [x] Full-screen board, no visible controls. Layout:
  - **Header:** station name (large) + current time.
  - **Body:** departures grouped by platform/direction. Each row: line-color bar, destination, next 2–3 times (`Leaving` / `3 min` / `11 min`), car count. *(Bike icon moved to Phase 6 as an optional extra.)*
  - **Footer (subtle):** "Updated 12 s ago"; turns amber/red when data is stale or offline.
- [x] Large, legible type sized for reading across a room (fluid sizing with `clamp()` / `vw`). *(Type scales to fill the screen; long names wrap to 2 lines.)*
- [x] Designed for landscape (1180×820 and 1366×1024); if the iPad is rotated, show a simple "rotate to landscape" message rather than a squeezed board. No scrolling — if too many destinations, show the soonest N per platform.
- [x] Poll `/api/departures/:abbr` every ~15 s; tick "minutes" locally between polls is **not** done (avoid showing invented data) — just refresh "updated X s ago".
- [x] Graceful states: loading, no trains (late night — "No scheduled departures"), offline/stale. *(Dimmed after 3 min, "No live data" after 10 min.)*
- [x] Hard-coded default station for now (configurable via `?station=XXXX`). *(EMBR.)*

**Acceptance (Playwright MCP, `ipad-check` skill):** board renders at all four iPad viewports without
overflow or truncated destinations; empty/night fixture shows the empty state; blocking `/api/*`
shows the stale/offline indicator within one poll; zero console errors.

---

### Phase 3 — Station selection & settings

**Owner:** `board-ui` (+ `bart-backend` if server-side settings are used)

- [x] **Hidden settings entry**: long-press (~1.5 s) anywhere on the header (or a 3-finger tap). Nothing visible on the board indicates it. Guided Access still allows touch, so this works while locked. *(Long-press works anywhere on screen, so it also works in error states. User choice.)*
- [x] Settings panel (full-screen sheet, big touch targets):
  - Station picker — searchable list from `/api/stations`.
  - Optional filter: one platform / one direction only.
  - Number of departures per destination (2 or 3).
  - Theme settings (wired up in Phase 4). *(The section is added in Phase 4; no placeholder now.)*
  - "Done" closes the panel; auto-closes after 60 s of inactivity so the board never stays stuck on settings. *(Changes apply and save on every tap.)*
- [x] Persist settings in `localStorage` *(the server mirror below was removed in the Vercel prep, 2026-12-08: settings are per-device now)* **and** mirror them to the server (`GET/PUT /api/settings`, saved to a small JSON file) so a cleared Safari cache or a reboot doesn't lose the station. Server copy wins on first load if local is empty. *(`data/settings.json`; a newer server copy also wins.)*
- [x] URL params override settings (handy for testing and bookmarks).

**Acceptance:** Playwright MCP long-presses header → panel opens; choose a different station → board
switches within one poll; reload page → selection persists; panel auto-closes after timeout.

---

### Phase 4 — Themes: Dark, Light, Auto

**Owner:** `board-ui`

- [x] Design token sets (CSS custom properties) for dark and light. Dark uses near-black background with high-contrast text (classic transit-board feel); light is a clean white board. BART line colors must stay legible on both (check yellow on white!). *(Light bars get a dark outline; every text token ≥ 4.5:1 in dark, light and night.)*
- [x] Theme modes: **Auto (sunrise/sunset)** — the **default** — plus **Light**, **Dark**, **Auto (schedule)**, **Follow system**.
  - Schedule: user picks "Dark from 19:00 to 07:00" (handles ranges crossing midnight).
  - Sunrise/sunset: computed locally from the selected station's lat/long (from the station list) — no extra API.
- [x] Theme re-evaluated every minute; smooth transition (short fade, no flash). *(Checked every second; 600 ms fade; a boot script paints the last theme before first load.)*
- [x] Optional: dim brightness further in the deep-night window (lower-contrast "night" palette) since the iPad can't auto-dim inside Guided Access reliably. *(Off by default; 23:00–05:00 Pacific, dark theme only.)*

**Acceptance:** Playwright MCP verifies each mode; fake the clock (`browser_evaluate` / Playwright
clock) across the computed sunset and sunrise times (and a winter and a summer date) and confirm the switch; contrast check on both themes;
screenshots of every viewport × theme.

---

### Phase 5 — iPad kiosk hardening

**Owner:** `board-ui` · **Verified by:** `qa-playwright` + a real-iPad check

- [x] Home Screen web-app mode: `apple-mobile-web-app-capable`, status-bar style, app icon, `manifest.json` → full-screen with no Safari UI.
- [x] Disable accidental interactions: no text selection, no pinch-zoom, no pull-to-refresh/bounce, no double-tap zoom.
- [x] Keep-awake: document using iPad Settings (Auto-Lock "Never" / Guided Access time limits); also request a Screen Wake Lock (supported on iOS 27) and request it again when the page becomes visible.
- [x] Self-healing:
  - Reconnect loop with backoff when the server is unreachable; keep showing last data + offline badge.
  - Auto full-reload once a night (e.g. 03:30) to clear any memory build-up and pick up new frontend versions.
  - Server sends an app version in `/api/health`; client reloads itself when it changes (deploy without touching the iPad).
- [x] Burn-in/ghosting care: a tiny periodic pixel shift of the layout (invisible to viewers).
- [ ] Verify on the **actual iPad** in Guided Access for a few hours; note issues in `docs/DECISIONS.md`. *(deferred to Phase 7, against the Vercel URL; checklist in `docs/IPAD-SETUP.md`)*

**Acceptance:** app runs overnight on the iPad without going blank; stopping and restarting the
server recovers on its own; deploying a CSS change shows up on the iPad without touching it.

---

### Phase 6 — Useful extras (still clutter-free)

**Owner:** `bart-backend` + `board-ui`

- [x] **Service advisories** (`bsa`): a single slim banner only when there is an active advisory; hidden otherwise.
- [x] Delay/cancellation styling (e.g. "+4 min" in amber, struck-through cancelled).
- [x] Optional elevator outage line for the selected station.
- [x] Optional tiny bike icon per row (moved from Phase 2; off by default, since nearly every train allows bikes).
- [x] Optional "walk time" setting. *(Changed in planning: trains are never hidden; a row shows "Leave now" when a train is walk to walk + 1 min away.)*
- [x] Every extra is **off by default or auto-hidden** — the no-clutter rule wins.

**Acceptance:** advisory fixture shows the banner; no-advisory fixture shows nothing; screenshots
confirm the board still looks uncluttered.

---

### Phase 7 — Deploy to Vercel (last phase)

**Owner:** main session (+ `bart-backend` for fixes) · **Verified by:** `qa-playwright` + a real-iPad check

The code was made Vercel-ready ahead of time (`docs/phases/VERCEL-PREP.md`): root `index.js` entry,
`vercel.json` (region `sfo1`, `Cache-Control: no-cache`), build id from `VERCEL_DEPLOYMENT_ID`, no
server-side files, and no `/api/settings`. This phase does the actual deploy.

- [x] Repo ready to import: GitHub `main` up to date (it was still at Phase 0), `.env` never committed, unit and UI tests green. *(Phase 7 prep, 2026-12-09)*
- [x] `engines.node` pinned to `"26.x"` (Vercel maps `>=24` to 26.x anyway; matches local Node 26).
- [x] `npm run check:deploy -- <url>` runs the production checks below, key-leak scan included. Dry run passed against a local `npm start` with live BART.
- [ ] Import the GitHub repo into Vercel (Hobby). Framework preset: Express / Other, no build command.
- [ ] Set `BART_API_KEY` for Production (and Preview, if previews are used). Never in the repo.
- [ ] Check the build log shows Node 26.x (from `engines.node`).
- [ ] Verify production with `npm run check:deploy -- https://<project>.vercel.app`: `/` serves the board, `/api/health` shows `build`, `/api/departures/EMBR` returns live data, `/api/settings` is a 404, and the key appears in no response.
- [ ] A second deploy changes `build`, and an open board reloads by itself within about 5 min.
- [ ] Optional: a custom domain.
- [ ] iPad: open the Vercel URL, Add to Home Screen, set the station inside the app, Guided Access (`docs/IPAD-SETUP.md`).
- [ ] Real-iPad check from Phase 5 against the Vercel URL.

**Acceptance:** the iPad runs the board from the Vercel URL overnight; turning Wi-Fi off and on recovers by
itself; pushing a CSS change shows up on the iPad without touching it.

---

### Phase 8 — Polish & future ideas (optional backlog)

- Multiple boards / rotating between two stations (e.g. home station + work station).
- Weather or clock-only "screensaver" between 01:00 and 05:00 when BART isn't running.
- Show "Last train" warning near closing time.
- GTFS-Realtime feed as an alternative/fallback data source if the legacy API changes.
- A second display (old phone / tablet) — free thanks to the server-side cache.

---

## Risks & mitigations

| Risk | Mitigation |
|------|------------|
| Works locally, breaks on Vercel | No server-side files; JSON loaded with `import … with { type: 'json' }` so it's bundled; `express.static` only matters locally; Phase 7 verifies production. |
| Public URL is found by others | It's read-only (no settings API). Worst case: extra BART calls on the public test key. |
| Vercel cold starts reset the in-memory cache | One iPad polls ~4×/min; the client timeout and backoff absorb a slow first request. |
| Playwright WebKit differs from real iPad Safari | Final checks on the real device in Phase 5. |
| BART API outage / format change | Stale-data fallback, fixtures-based tests catch shape changes, GTFS-RT noted as plan B. |
| iPad sleeps or Safari reloads the tab | Auto-Lock off + Guided Access, Home Screen mode; settings persist in `localStorage`. |
| Settings gesture triggered by accident | Long-press threshold + auto-close timeout. |

## Open questions

1. Default station? (If none is set, the board opens the station picker on first launch.)
