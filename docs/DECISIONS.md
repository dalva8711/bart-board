# Decisions

| Date | Decision | Why |
|------|----------|-----|
| 2026-12-07 | Display is an **iPad Air on iOS 27**, **landscape only** | It's the user's spare device. With a current Safari, no old-browser workarounds are needed. |
| 2026-12-07 | Server host is a **Windows desktop** (always on). Development happens on macOS. *(superseded 2026-12-08: Vercel, see below)* | That's the user's always-on machine. All code and scripts must be cross-platform. |
| 2026-12-07 | Default theme is **Auto: dark from sunset to sunrise** | User preference. Computed from the station's `gtfs_latitude`/`gtfs_longitude`. |
| 2026-12-07 | Code reaches Windows through a **private GitHub repo** *(superseded 2026-12-08: Vercel, see below)* | Updating is just `git pull` (Phase 7 `update.ps1`). |
| 2026-12-07 | Use **BART's public test key** for now | Approved by the user. Swap in a personal key in `.env` whenever they like. |
| 2026-12-07 | **Express 5** is the only runtime dependency; Node built-ins for env, watch, test and fetch | Fewer parts to break on an unattended box. |
| 2026-12-07 | `HOST` defaults to `127.0.0.1`; the Windows `.env` sets `0.0.0.0` *(superseded 2026-12-08: Vercel, see below)* | Not exposed on the network during development. |
| 2026-12-07 | Playwright tests run in **WebKit** on port 8181 against mock data | WebKit matches iPad Safari. Mock data keeps tests deterministic and lets them run while the dev server is up. |
| 2026-12-07 | Every phase starts with a written, approved plan (`docs/phases/PHASE-<N>.md`) | User requirement. |
| 2026-12-07 | `updatedAt` is UTC ISO (`...Z`); `serverTime` is sent too | Same instant as an offset time, easier to parse. The UI can compute data age even if the iPad clock is off. |
| 2026-12-07 | Mock mode: `etd-<abbr>.json` if present (only EMBR), else `etd-empty.json` | Never shows trains BART didn't return for that station. Gives Phase 2 an empty-state to test. |
| 2026-12-07 | `server/data/stations.json` snapshot is a fallback for station validation | Validation still works if BART is down at boot. Served with `updatedAt: null`; the live list replaces it. |
| 2026-12-07 | An estimate with unparseable `minutes`/`platform` is dropped, not defaulted | Rule 5: never show invented data. |
| 2026-12-07 | Default station is **EMBR** until Phase 3 settings | User choice. It's also the only station with a real mock fixture. |
| 2026-12-07 | Old data: footer amber at ≥ 60 s or `stale`, red when our server is unreachable; times dimmed at 3 min; replaced by "No live data · last update …" at 10 min | User choice. BART times quickly become wrong, so very old data is hidden rather than shown as current. |
| 2026-12-07 | Fit-to-screen is **scale, then wrap, then trim**: type grows to fill the screen down to a floor (destination ≈ 24 px at 1180); only names too wide at the floor wrap (≤ 2 lines); rows are trimmed only at the floor | User choice after QA found real long names removing rows that would have fit. |
| 2026-12-07 | Bike icon moved from Phase 2 to Phase 6 (optional, off by default) | The flag is true for nearly every train, so it's clutter without information. |
| 2026-12-07 | Settings open with a 1.5 s **long-press anywhere on screen** (still finger, single pointer) | User choice. It also works in error states ("Unknown station", "Can't reach the board server"), when settings are needed most. |
| 2026-12-07 | Settings **apply and save on every tap**; Done and the 60 s auto-close only close the sheet | User choice. Nothing is ever half-applied or lost. |
| 2026-12-07 | Settings live in `localStorage` and in `data/settings.json` on the server (git-ignored). At startup: local empty → adopt the server copy; local pending → push it; server `savedAt` newer → adopt it. Only server-assigned `savedAt` values are compared *(superseded 2026-12-08: Vercel, see below)* | A cleared Safari cache or a new device still gets the station, and a wrong iPad clock can't make an old setting win. |
| 2026-12-07 | One settings PUT at a time; changes made meanwhile go in one follow-up PUT. A 4xx reverts to the last copy the server accepted *(superseded 2026-12-08: Vercel, see below)* | Prevents the server writing taps out of order, and a rejected (e.g. unknown) station from sticking on the iPad. |
| 2026-12-07 | URL overrides (`station`, `platform`, `dir`, `times`) apply for one page load and are never saved. A panel tap saves what's shown plus the change, then drops the query string | The board never jumps to a different station when you change something. |
| 2026-12-07 | `--mock` keeps settings in memory *(superseded 2026-12-08: Vercel, see below)* | `npm run mock` and the UI tests never touch the real settings file. |
| 2026-12-07 | Data age is computed as `(serverTime − updatedAt) + (now − receivedAt)` | Correct even when the iPad clock is off. |
| 2026-12-08 | Settings gain an **optional** `theme` key `{ mode, darkFrom, darkTo, nightDim }`; a copy without it gets the default (Auto by sun, 19:00–07:00, night dim off). The storage key stays v1 | Copies saved before Phase 4 (localStorage, `data/settings.json`, a stale tab) keep working instead of being rejected and reverted. |
| 2026-12-08 | Theme times are **Pacific** (`America/Los_Angeles`), like the clock | The board doesn't depend on the iPad's time zone setting. |
| 2026-12-08 | Sunrise/sunset use the station's `lat`/`lon` sent with `/api/departures`; Embarcadero's coordinates are the fallback before the first payload | No extra request. Across BART, sunset differs by only a few minutes. |
| 2026-12-08 | Night dim (lower-contrast palette) is **off by default**, and applies only with the dark theme, 23:00–05:00 | User choice. There's no web API for screen brightness. |
| 2026-12-08 | Schedule times use −/+ buttons in **30-minute steps** | User choice. Big targets, and no native picker popping up inside Guided Access. |
| 2026-12-08 | A small classic `theme-boot.js` in `<head>` paints the last theme before first load (flipped if its next change has passed) | No dark flash when a light-theme board reloads. |
| 2026-12-08 | Request timeouts use a plain `setTimeout` that aborts the request's own `AbortController`, not `AbortSignal.timeout`/`any` | QA found the combined signal could be lost under load in WebKit, which stopped polling for good (~14 of 50 stress runs). |
| 2026-12-08 | `/api/health` sends a **`build`** id: a 12-hex sha256 of every file in `public/`, computed when the server starts. Static files are sent with `Cache-Control: no-cache` | `version` in package.json doesn't change for a CSS edit. After a deploy and restart, the board sees a new build and reloads, and revalidation means it gets the new files. |
| 2026-12-08 | The board checks `/api/health` every 5 min and when the server is reachable again after being offline. A new `build` → reload | Deploy without touching the iPad. |
| 2026-12-08 | **Reload only right after a successful `/api/health`** (new build or nightly). Otherwise wait for the next check | Safari's "cannot connect" page can't recover by itself, so a reload while the server is down would leave the kiosk blank. |
| 2026-12-08 | Nightly reload at **03:30 Pacific**, only after ≥ 1 h uptime | Clears memory build-up and picks up stale settings. The uptime guard prevents a reload loop. |
| 2026-12-08 | When **our server** is unreachable, polling backs off 2 s, 4 s, 8 s, 15 s, 30 s, then 60 s (±10 % jitter). `online`/visible retry at once. BART-down keeps 15 s | Quick recovery from a restart without hammering a dead server. The server cache already protects BART. |
| 2026-12-08 | Screen Wake Lock is a best-effort extra (silent if it fails). Auto-Lock "Never" + Guided Access is the real keep-awake (`docs/IPAD-SETUP.md`) | WebKit can refuse or drop the lock. |
| 2026-12-08 | Burn-in care: `#app` moves through a 9-step cycle within ±2 px, one step every 3 min, always on | Invisible from across the room. The padding is ≥ 16 px, so nothing clips. |
| 2026-12-08 | Real-iPad check deferred until the Windows host is set up *(superseded 2026-12-08: Vercel, see below)* | User request: finish the code first. Checklist in `docs/IPAD-SETUP.md`. |
| 2026-12-08 | **Hosting moves to Vercel** (Hobby, region `sfo1`, Git deploys from `main`). Windows is dropped entirely. Deploying stays the **last phase** (Phase 7); the code is only made Vercel-ready now (`docs/phases/VERCEL-PREP.md`) | User choice: no home machine to keep awake and reachable. |
| 2026-12-08 | Vercel entry is a root `index.js` that default-exports `createApp({ apiKey })` and doesn't listen. `server/index.js` stays the local entry | Vercel's Express zero-config looks for a default export at the root. Local scripts don't change. |
| 2026-12-08 | **Settings are per-device, in `localStorage` only.** `GET/PUT /api/settings`, `server/settings*.js` and `data/settings.json` are removed. The record is `{ settings }` under the same v1 key; old `{ settings, savedAt, pending }` records still load | User choice. Vercel has no permanent disk, and a public write endpoint would let anyone change the board. Cost: cleared Safari data or a new Home Screen app means setting the station again with one long-press. |
| 2026-12-08 | On Vercel the `build` id is the first 12 hex of sha256(`VERCEL_DEPLOYMENT_ID`); locally it's still the hash of `public/` | The function can't read `public/` (the CDN serves it). Every deploy gets a new id, so the Phase 5 reload-on-new-build works unchanged. |
| 2026-12-08 | `vercel.json` sets `Cache-Control: no-cache` for static files (the Phase 5 `express.static` header still applies locally). API responses get no `s-maxage` | Same revalidate-on-reload behavior as Phase 5. CDN-cached departures would make `serverTime` (and so the data age) wrong. |
| 2026-12-08 | `package.json` and the stations snapshot are loaded with `import … with { type: 'json' }` | Guarantees Vercel's bundler includes them. `readFileSync` on a computed path may be missed. |
| 2026-12-08 | The production URL is public and read-only (health, stations, departures). No Deployment Protection on production | The iPad can't log in. Nothing can be changed, and the worst case is extra calls on the public BART test key. |
| 2026-12-08 | Delays: amber time + small `+N`, only at **≥ 2 min** delay; cancelled times struck through and dimmed. Always on | BART's `minutes` already include the delay and are never changed. The 2-min floor keeps routine jitter from painting the board amber. |
| 2026-12-08 | Advisory banner is **on by default but auto-hidden**: only BART-wide or this-station advisories; several rotate every 15 s (no animation, `1/2` counter); ≤ 2 lines; hidden once its data is ≥ 10 min old; "No delays reported." = none | User choice. The banner is empty almost all the time, and an old advisory must not look current (rule 5). |
| 2026-12-08 | Elevator-outage line and bike icon are **off by default**. Elevator outages match by station abbreviation (`elev` text is `ABBR: location` items separated by `;`) | No clutter. The real `elev` response uses abbreviations, so matching doesn't depend on fuzzy station names. |
| 2026-12-08 | Bike icon is **per row** (the row's next train), as in PLAN.md | User choice. |
| 2026-12-08 | Walk time (0–30 min, −/+ in 1-min steps, **0 = off**) never hides trains or changes minutes. A row shows **"Leave now"** when a non-cancelled train is walk to walk + 1 min away | User choice: the board still shows exactly what BART sent, plus a cue for when to go. |
| 2026-12-08 | Settings gain an **optional** `extras` key `{ advisories, elevators, bikes, walkMin }` (missing → defaults); storage key stays v1 | Same compatibility rule as `theme` in Phase 4. |
| 2026-12-08 | `/api/advisories` cached 60 s, `/api/elevators` 5 min (coalesced, last-good fallback). The board polls advisories every 60 s and elevators every **2 min**, only when the extra is on. Neither feed counts toward `/api/health` `upstream` | Server TTL + poll interval stays well under the 10-min hide rule, even with one failed poll. Health keeps describing departures and stations only. |
| 2026-12-08 | A notice served with `stale: true` stays visible with a muted "· as of 9:41 PM" (Pacific); it still hides at 10 min old | Rule 5 (mark old data) without removing an advisory exactly when BART is struggling. |
| 2026-12-08 | "Leave now" sits in its row's cars cell (the car count is hidden underneath, so the column width doesn't change); destinations never break mid-word. With bikes on, the icon stays attached to the last word | QA found an extra column squeezed names and trimmed a train. Turning walk time on now changes nothing else on the board. |
| 2026-12-09 | `engines.node` pinned to **`26.x`** (was `>=24`) | Vercel maps `>=24` to the latest 26.x anyway; pinning makes it explicit and matches the Node 26 every local test runs on. Node 26's `fetch` uses HTTP/2 on Vercel; `server/` never reads `statusText`, and `VERCEL_FETCH_DISABLE_H2=1` is the fallback if BART misbehaves. |
| 2026-12-09 | `npm run check:deploy -- <url>` (`scripts/check-deploy.js`) runs the production checks against any URL, the key-leak scan included | There's no local Vercel build without linking the project, so this is how a deploy (or a local `npm start`) gets verified the same way every time. |
| 2026-12-09 | Claude commits, pushes and merges its own phase PRs; GitHub `main` matches each finished phase | Vercel deploys from GitHub `main`, which had fallen behind at Phase 0. |

## BART API notes (observed 2026-12-07)

- All values are strings (`"minutes":"2"`, `"length":"9"`). `minutes` can be `"Leaving"`.
- `delay` is in **seconds**.
- An invalid station returns `root.message.error.text` (`"Invalid orig"`) with HTTP 200.
- Advisories (`bsa`) return an array, even when there's only one advisory.
- The API key doesn't appear in responses, so fixtures are safe to commit.
