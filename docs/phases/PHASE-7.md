# Phase 7: Deploy to Vercel

**Status:** repo prep done 2026-12-09. The Vercel import, production checks and real-iPad run are next, on your side.

## Context
The Vercel prep (`docs/phases/VERCEL-PREP.md`) already made the code Vercel-shaped: root `index.js` default-exports the app, `vercel.json` (`sfo1`, `no-cache`), JSON imports, build id from `VERCEL_DEPLOYMENT_ID`, no `/api/settings`. You'll do the Vercel side yourself (import, env var, domain, iPad). My job is to make sure nothing gets in the way on your side and that the result can be checked.

What I found while planning:
- **GitHub is 7 commits behind.** `origin/main` (private repo `dalva8711/bart-board`) is still at *Phase 0*, so importing it into Vercel now would deploy a placeholder. This is the main blocker.
- `.env` has never been committed (checked all history). The key-leak unit tests exist (`tests/server/client.test.js:121`).
- `npm test`: 165 passing.
- **Node version:** `engines.node` is `">=24"`. Vercel's docs say that maps to the **latest 26.x**. Local dev and every test run use Node 26.14. Pinning `"26.x"` keeps them the same and makes the build reproducible. PLAN suggested `24.x`, but 26 matches what we test on, and it's the current LTS.
- **Node 26 on Vercel:** the built-in `fetch` uses HTTP/2, where `statusText` is empty. `server/` never reads `statusText`, so nothing breaks. If BART ever misbehaves over h2, the fix is a one-line env var, `VERCEL_FETCH_DISABLE_H2=1` (I'll document it).
- Vercel CLI isn't installed, and `vercel build` would need a linked project, so I can't run a true Vercel build locally. A deploy-check script (below) covers that gap.

## Scope
1. **Pin Node:** `package.json` `engines.node` → `"26.x"`.
2. **Deploy check script:** `scripts/check-deploy.js` plus `npm run check:deploy -- <url>` (`node --env-file-if-exists=.env scripts/check-deploy.js`, a plain node command). It runs the PLAN's production checks against any base URL:
   - `/` → 200 HTML (the board page); `/styles.css` → 200 with `Cache-Control: no-cache`
   - `/api/health` → `ok`, `mock:false`, `build` is 12 hex (printed so two deploys can be compared)
   - `/api/stations` → live list (`updatedAt` not null)
   - `/api/departures/EMBR` → 200, `stale:false` (empty platforms at night = warning, not failure)
   - `/api/advisories`, `/api/elevators` → 200
   - `/api/settings` → 404
   - If `BART_API_KEY` is set (from `.env` or the shell), it appears in **no** response body or header
   - Exit code 0/1 and one line per check. Exports `runChecks(baseUrl, { key, fetch })`, and the CLI runs only under `import.meta.main`.
3. **Test:** `tests/server/check-deploy.test.js` runs `runChecks` against a local `createApp` (fake source, fake key, real `public/`). It must pass, and must fail when a stub server echoes the key or answers `/api/settings`.
4. **Docs:**
   - `docs/phases/PHASE-7.md` holds this plan plus a **"Your steps on Vercel"** run-book: import repo → preset *Express/Other*, no build command, root dir `/` → set `BART_API_KEY` (Production, and Preview if you use it) → deploy → `npm run check:deploy -- https://<project>.vercel.app` → redeploy and confirm `build` changes → iPad per `docs/IPAD-SETUP.md`. It also lists troubleshooting (missing key → 502 on departures; `VERCEL_FETCH_DISABLE_H2`; logs location).
   - `CLAUDE.md`: Commands row for `check:deploy`, `scripts/` in Layout, and `bart-backend` owns `scripts/`. `.claude/agents/bart-backend.md`: same ownership line.
   - `.claude/skills/run-board/SKILL.md` production section: use `check:deploy`.
   - `docs/DECISIONS.md`: 2026-12-09 rows for the Node `26.x` pin and the deploy-check script.
   - `docs/PLAN.md` Phase 7: add and tick "repo ready + pushed", "Node pinned", "deploy check script". Your Vercel/iPad boxes stay open.

Not doing: `.vercelignore` (only `public/` is served and the function bundle is traced, so it adds risk without benefit); any change to `public/` or app behavior; linking or deploying Vercel.

## Agents and order
0. Me: copy this plan to `docs/phases/PHASE-7.md`.
1. **`bart-backend`:** `package.json`, `scripts/check-deploy.js`, `tests/server/check-deploy.test.js`. Me, meanwhile: the docs.
2. No UI change, so no `qa-playwright` MCP pass. `npm run test:ui` still runs as a regression check.

## Verification
- `npm test` and `npm run test:ui` green.
- **Local dry run against live BART:** `npm start` (real key from `.env`), then `npm run check:deploy -- http://127.0.0.1:8080` all pass (that's the same set of checks you'll run against Vercel).
- Vercel-entry parity: `node -e "import('./index.js').then(m => console.log(typeof m.default))"` → `function`, no port opened.
- `/code-review` on the diff; fix findings.

## Close out
Outcome section in `PHASE-7.md`, PLAN.md boxes, then (per your go-ahead):
1. `git push origin main` first, so GitHub catches up on the 7 finished phases already on local `main` (Phase 1–6 + Vercel prep).
2. Phase 7 work on branch `phase-7-deploy-ready` → commit → push → `gh pr create` → `gh pr merge` (merge commit) → pull `main` locally.
3. Confirm `origin/main` == local `main` and shows the Phase 7 commit. Nothing is linked to Vercel yet, so no deploy happens.

After you've deployed, give me the URL and I'll run `check:deploy` against it, then we finish the remaining Phase 7 boxes together.

## Risks
- Can't run a real Vercel build here; the first deploy is the true test. Mitigations: the check script, plus the run-book's troubleshooting.
- `check:deploy` key check only works if the key in your shell/`.env` is the same one set on Vercel; if they differ, it also scans for the one you pass (`BART_API_KEY=... npm run check:deploy -- <url>` is not allowed in npm scripts, but fine to type in a shell).
- Public URL uses BART calls on your key (accepted in the Vercel prep).

## Your steps on Vercel (run-book)
1. **Import:** vercel.com → *Add New… → Project* → import `dalva8711/bart-board` (give Vercel's GitHub app access to this private repo if it asks). Plan: Hobby.
2. **Project settings:** Framework preset **Express** (or *Other*). Root directory `./`. **No build command**, no output directory, and leave the install command at its default (`npm install`). Vercel finds the root `index.js` and serves `public/` from its CDN. Region (`sfo1`) and headers come from `vercel.json`.
3. **Environment variable:** `BART_API_KEY` = your key (the one in your local `.env`), for **Production** (and Preview if you want preview deploys to show live data). Never commit it.
4. **Deploy.** In the build log, check that Node is **26.x**.
5. **Check it:** `npm run check:deploy -- https://<project>.vercel.app`. Every line should be PASS; a WARN for empty departures is normal overnight. Write down the `build` it prints.
6. **Redeploy** (Deployments → ⋯ → Redeploy, or push any commit), run the check again, and confirm `build` changed. A board left open reloads itself within about 5 minutes.
7. Optional: custom domain (Project → Settings → Domains).
8. **iPad:** follow `docs/IPAD-SETUP.md` against the Vercel URL, then the real-iPad check at the end of that file.

Send me the URL after step 4 and I'll run step 5 and close the remaining boxes with you.

### Troubleshooting
| Symptom | Likely cause / fix |
|---------|--------------------|
| `/api/departures/EMBR` → 502, `/api/stations` `updatedAt: null` | `BART_API_KEY` missing or wrong in Vercel. Set it, then **redeploy** (env var changes only apply to new deploys). |
| Live calls fail on Vercel but work locally | Node 26 `fetch` speaks HTTP/2 on Vercel. Add `VERCEL_FETCH_DISABLE_H2=1` and redeploy. |
| `/` is a 404 or JSON instead of the board | The preset/root directory is off: root must be the repo root so `public/` is picked up. |
| Board shows old CSS after a deploy | Wait ~5 min (the build-id check), or check that `/styles.css` has `Cache-Control: no-cache` (`check:deploy` tests it). |
| Logs | Vercel → Project → **Logs** (function output; the server never logs the key). |

## Outcome, repo prep (2026-12-09)
- **GitHub caught up:** `origin/main` was still at Phase 0. It was pushed up to Phase 6 + Vercel prep, and this phase is merged by PR, so Vercel imports the current code.
- **Built as planned:** `engines.node` set to `"26.x"`; `scripts/check-deploy.js` + `npm run check:deploy -- <url>`; `tests/server/check-deploy.test.js` (14 tests); Vercel run-book and troubleshooting above; docs updated (CLAUDE.md, PLAN, DECISIONS, run-board skill, bart-backend agent).
- **`/code-review` fixes (all minor):**
  - A missing key now shows as a WARN instead of a silent skip.
  - Redirects aren't followed, so every hop is scanned for the key.
  - The query and hash are stripped from the base URL.
  - An advisories or elevators 502 is a WARN (optional extras).
  - Error paths (`/api/departures/ZZZZ`, `/api/nope`) are checked and scanned too.
  - The unreachable-port test no longer races.
  - CLAUDE.md now says merging to `main` deploys once Vercel is linked.
- **Tests:**
  - `npm test`: 179 passing.
  - `npm run test:ui`: 310 passing.
  - Live dry run (`npm start` with the real key, then `check:deploy`): 11/11 PASS, the key in none of 76 bodies and headers.
  - The Vercel entry imports as a function and doesn't listen.
- **No UI change**, so no `qa-playwright` visual pass.
- **Open (your side):** Vercel import, `BART_API_KEY`, `check:deploy` against the live URL, the second-deploy `build` change, the iPad setup and the overnight real-iPad check.
