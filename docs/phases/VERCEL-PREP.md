# Vercel prep: make the board safe to host on Vercel (no deploy yet)

**Status:** Done 2026-12-08 (code and docs only; deploying is Phase 7).


## Context
The plan so far assumed an always-on Windows desktop on the LAN (NSSM service, firewall rule,
PowerShell update script). You'd rather host it on **Vercel**. That changes three things in the code:

1. **No permanent disk.** `data/settings.json` can't survive on Vercel. **Your choice:** drop the
   server copy. Settings live in the iPad's `localStorage` only, and `/api/settings` goes away.
2. **Public URL instead of LAN-only.** With no write endpoint left, the public surface is read-only
   (health, stations, departures). The BART key stays in a Vercel env var and never reaches the browser.
3. **Vercel's Express runtime.** `express.static` is ignored (`public/**` is served by Vercel's CDN),
   the app must be a **default export** from a root `index.js`/`app.js`/`server.js`, and
   `computeBuild(public/)` can't read `public/` inside the function.

**Your choice:** drop Windows entirely. Phase 7 becomes "Deploy to Vercel" and **stays the last
phase**. This change only makes the code and docs Vercel-ready. Nothing gets deployed, no Vercel
account is linked, and nothing is pushed.

Checked in Context7 (Vercel docs): Express zero-config entrypoints + default export; `public/**`
served by the CDN; `express.static` ignored; `VERCEL_DEPLOYMENT_ID` available at runtime;
`vercel.json` `headers` and `regions`; Node major taken from `engines.node`.

## Step 0 (me, right after approval)
Copy this plan into `docs/phases/VERCEL-PREP.md` (a cross-cutting change, not a numbered phase). Its
Outcome section gets filled in at close-out.

## Design
- **Vercel entry:** new root `index.js`: `export default createApp({ apiKey: process.env.BART_API_KEY })`.
  It doesn't listen. `server/index.js` stays the local entry for `npm run dev/mock/start`.
- **Bundling:** `server/app.js` reads `package.json` and `server/data/stations.json` with
  `readFileSync` + computed paths, which Vercel's file tracing may miss. Switch both to static
  `import … with { type: 'json' }`, so they're always bundled. `tests/fixtures` is only for mock/local use.
- **Build id:** `build = VERCEL_DEPLOYMENT_ID ? sha256(id).slice(0, 12) : computeBuild(publicDir)`.
  The 12-hex contract is unchanged, and every deploy gives a new id, so the iPad reloads itself
  after each deploy (Phase 5 logic, no client change). Local behavior stays the same.
- **Static headers:** `vercel.json` sets `Cache-Control: no-cache` on static paths (same as Phase 5's
  `express.static` header, which stays for local runs). API responses get no `s-maxage`, so the CDN
  never caches them, and the data age (`serverTime`/`updatedAt`) stays honest.
- **Region:** `vercel.json` `"regions": ["sfo1"]` (close to BART). The in-memory ETD cache works per
  Fluid instance. That's fine for one iPad (~4 requests/min), and BART load stays trivial.
- **Settings, server:** delete `server/settings.js`, `server/settings-store.js`, the GET/PUT
  `/api/settings` routes and `tests/server/settings.test.js`. `/api/settings` now falls through to the
  existing `/api` 404 handler.
- **Settings, client:** `public/settings.js` drops `resolveStartup`. A record becomes `{ settings }`.
  `loadLocal` still accepts old `{settings, savedAt, pending}` records under the same v1 key (ignoring the
  extra fields), so the iPad keeps its station. `board.js` drops `syncSettings`/`pushSettings`/
  `confirmed`/`putting`/`synced` and the retry hooks. A panel tap saves straight to `localStorage`.
  Kept as-is: URL overrides apply for one load only; an unknown `?station=` is never saved (the client
  already falls back to the saved/default station).

## Files
| Owner | Files |
|-------|-------|
| `bart-backend` | `index.js` (new, root), `vercel.json` (new), `server/app.js`, delete `server/settings.js` + `server/settings-store.js`, `tests/server/*` (delete settings.test.js; health test for the `VERCEL_DEPLOYMENT_ID` build path; `/api/settings` → 404; a test that `index.js` default-exports an app without listening) |
| `board-ui` | `public/settings.js`, `public/board.js`, `tests/public/settings.test.js` |
| `qa-playwright` | `tests/ui/helpers.js` (remove the `settingsStore` fixture / `/api/settings` stub), `tests/ui/settings.spec.js` (remove the "save requests", "one PUT at a time", "save retry", "real server store" and server-adopt persistence tests and the 400-revert test; keep or add: reload keeps the station from localStorage, an old-format record still loads, no request to `/api/settings` ever) |
| me (docs) | `CLAUDE.md`, `docs/PLAN.md`, `docs/DECISIONS.md`, `docs/IPAD-SETUP.md`, `docs/phases/VERCEL-PREP.md`, `.claude/skills/run-board/SKILL.md`, `.claude/agents/bart-backend.md`, `.env.example`, `.gitignore` (drop `/data/`) |

## Documentation changes
- **CLAUDE.md:** intro (hosted on Vercel, opened by URL). Rule 3 becomes "Runs on macOS locally and on
  Vercel (Linux)": keep plain `node …` npm scripts and `node:path`, drop PowerShell. Rule 6: the key
  lives in `.env` locally and in Vercel project env vars. Layout: root `index.js` = Vercel entry,
  `vercel.json`, no settings store.
- **PLAN.md:** intro and non-goals (public read-only URL, no accounts). New architecture diagram
  (iPad → HTTPS → Vercel CDN + Express function → api.bart.gov). Tech table: process manager → Vercel.
  Target env: host → Vercel. Phase 0 "install Node on Windows" → struck as obsolete. Phase 3 server-mirror
  item annotated "removed in the Vercel prep". Phase 7 rewritten as **Deploy to Vercel**, still the last
phase, all boxes open: import the repo, set `BART_API_KEY`, verify production, set up the iPad on the URL, and do the real-iPad check. `ops-deploy` agent
  removed. Windows risk row → Vercel risks.
- **DECISIONS.md:** new 2026-12-08 rows: Vercel host (Hobby, `sfo1`, Git auto-deploy from `main`);
  settings are per-device `localStorage` only; build id from `VERCEL_DEPLOYMENT_ID`; static `no-cache`
  via `vercel.json`; JSON imports for bundling. Superseded rows (Windows host, `HOST=0.0.0.0`, the
  `git pull` deploy, the server settings mirror/PUT rules, `--mock` memory store) get "*(superseded
  2026-12-08, see below)*" rather than being deleted, so the history stays readable.
- **IPAD-SETUP.md:** open `https://<project>.vercel.app` (no same-Wi-Fi requirement). The Home Screen
  app has its own storage and **no longer gets the station from the server**, so set it once with the
  long-press inside the app. Real-iPad checklist: "stop the server" → turn Wi-Fi off for a minute;
  "change CSS and restart" → push a CSS change and wait for the deploy.
- **run-board skill / bart-backend agent / .env.example:** remove Windows/NSSM/`0.0.0.0`. Add how to
  check production (`curl https://<project>.vercel.app/api/health`) and where the env vars live.

## Agents and order
1. **In parallel:** `bart-backend` (server + root entry + vercel.json + server tests) and `board-ui`
   (client settings simplification + unit tests). Me: all docs in the meantime.
2. **`qa-playwright`:** update `tests/ui/`, run `npm run test:ui`, then the `ipad-check` pass
   (1180×820 and 1366×1024, light and dark) against `npm run mock`.
3. Me: `npm test`, `/code-review`, fix what it finds.
4. Close out: Outcome section in `VERCEL-PREP.md`, PLAN.md updated (Phase 7 boxes stay open), and a
   local commit. No push and no deploy; those belong to Phase 7.

## Contracts
- Removed: `GET/PUT /api/settings` (now 404 `{error:'not_found'}`).
- Unchanged: `/api/health` `{ ok, version, build, mock, time, upstream }`, `/api/stations`,
  `/api/departures/:abbr`.
- localStorage `bartBoard.settings.v1`: writes `{ settings }`, reads old records too.

## Verification
- `npm test` and `npm run test:ui` green. The UI tests assert no `/api/settings` request is made.
- `qa-playwright` visual pass: board, settings sheet and themes look the same as at the end of Phase 5.
- Local Vercel parity: `node -e "import('./index.js').then(m => console.log(typeof m.default))"` → `function`, with no port opened.
- `VERCEL_DEPLOYMENT_ID=dpl_test node server/index.js --mock` → `/api/health` `build` is 12 hex and
  differs from the plain local run (also covered by a unit test).
- The production checks (live URL, key never in a response, reload after a deploy) are listed in
  Phase 7 for later.

## Risks
- **Per-device settings:** clearing Safari data (or reinstalling the Home Screen app) resets to EMBR.
  You accepted this. It's a single long-press to fix.
- **Public URL:** anyone with it can view the board and use up BART calls on our key. That's low
  impact with the public test key. Vercel's Standard Deployment Protection covers previews, not
  production, so the iPad needs no login.
- **Cold starts / instance churn:** the first request after idle can take ~1 s and resets the in-memory
  cache and `upstream` health stats. The client's 12 s timeout and backoff already cover this.
- **`engines: ">=24"`:** Vercel picks the latest matching Node major. If the build log warns, pin `"24.x"`.
- Vercel Hobby is for personal, non-commercial use, which fits.

## Outcome (2026-12-08)
- **Built as planned.** Root `index.js` (Vercel entry, default export, never listens, warns if `BART_API_KEY` is missing), `vercel.json` (`sfo1`, `Cache-Control: no-cache`), JSON imports for `package.json` and the stations snapshot, build id from `VERCEL_DEPLOYMENT_ID` (falling back to `VERCEL_GIT_COMMIT_SHA`, then the `public/` hash locally). `/api/settings`, `server/settings.js`, `server/settings-store.js` removed. Client settings are `localStorage`-only (`{ settings }`; old records still load and are rewritten on the next tap).
- **Beyond the plan:** `tests/public/theme.test.js` imported the deleted server validator, so its parity test became a client-only edge-case test. The root `index.js` has a bare `import 'express'`, because Vercel detects an Express entry by that import. `theme.spec.js` also moved from the server stub to localStorage assertions.
- **Tests:** `npm test` 111 pass. `npm run test:ui` 240 pass: the settings sync tests are gone, and a new auto guard fails any test that requests `/api/settings`. Settings and theme specs ×3 repeat had no flakes. The visual pass at 1180/1366, light and dark, plus portrait and offline, looks the same as Phase 5. It ran with Playwright WebKit directly, because the Playwright MCP browser was locked by another process.
- **`/code-review` fixes:** commit-SHA fallback for the build id; missing-key warning in the Vercel entry; dead body-parser branches removed from the error handler; `bart-backend` agent description and `package.json` description updated.
- **Accepted:** an old record still marked `pending` with a station the server would have rejected now loads as-is and shows "Unknown station" until a long-press. That's unlikely (the panel only offers real stations) and one tap fixes it.
- **Left over locally:** `data/settings.json` from earlier runs. It's still git-ignored and safe to delete.
- **Not done (Phase 7):** linking Vercel, setting `BART_API_KEY`, the production checks and the real-iPad run.
