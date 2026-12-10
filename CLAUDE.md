# BART Board

A live BART departure board hosted on **Vercel** and shown full-screen on an iPad Air (iOS 27,
landscape) locked in Guided Access. Phase 7 (deploying to Vercel) is the last phase. Vercel deploys from GitHub `main`. The full roadmap is in `docs/PLAN.md`, and decisions are recorded in `docs/DECISIONS.md`.

## Rules

1. **Plan before every phase.** Never start building a phase of `docs/PLAN.md` without an approved plan:
   1. **Plan** in plan mode: re-read PLAN.md, DECISIONS.md and the previous `docs/phases/PHASE-<N>.md`, look at the code, check library docs with Context7, then write `docs/phases/PHASE-<N>.md` (scope, files, agent assignments and order, contracts, test plan, risks and questions).
   2. **Approve:** show the plan and wait for the user. Write no code before approval.
   3. **Build** with the agents. If the plan proves wrong, stop, update the plan file and check in again.
   4. **Verify:** `npm test`, `npm run test:ui`, a `qa-playwright` pass (for UI changes) and `/code-review`.
   5. **Close out:** add an Outcome section to the phase file, tick the boxes in PLAN.md, then commit on a branch, push, open a PR and merge it, so GitHub `main` matches the finished phase. Once the Vercel project is linked, **merging to `main` is a production deploy**: merge only finished, verified work, and say in the report that it deployed.
2. **No clutter.** The board shows departures and nothing else by default. No visible buttons or chrome. Settings sit behind a hidden long-press. Any extra feature is off by default or auto-hides.
3. **Must run locally (macOS) and on Vercel (Linux, serverless).**
   - npm scripts are plain `node ...` commands: no `&&` chains, `rm -rf`, `VAR=x cmd` or bash.
   - Build paths with `node:path` (never by joining strings with `/`).
   - The server keeps **no files at runtime** (Vercel has no permanent disk) and no state that must survive between requests beyond a best-effort in-memory cache.
   - Load bundled data with `import … with { type: 'json' }`, not `readFileSync` on a computed path (Vercel's bundler may miss it). Mock fixtures are local-only.
   - Static files are served from `public/` by Vercel's CDN; `express.static` only matters locally. Headers for static files go in `vercel.json`.
4. **Display target:** iPad Air, Safari/WebKit on iOS 27, **landscape only** (1180×820 primary, 1366×1024 secondary). Modern JS and CSS are fine. Vanilla JS with no build step.
5. **Never show invented data.** Show only what BART returned, and mark it stale if it's old.
6. **Secrets:** never commit `.env`, and never log or return the BART API key to the browser. Locally the key is in `.env`; on Vercel it's a project environment variable (`BART_API_KEY`).
7. **Minimal dependencies.** Runtime uses Express 5 only. Prefer Node built-ins (`fetch`, `node:test`, `--env-file`, `--watch`).

## Commands

| Command | What it does |
|---------|--------------|
| `npm run dev` | Server with auto-restart on http://127.0.0.1:8080, live BART data |
| `npm run mock` | Same, but serves `tests/fixtures/` instead of calling BART |
| `npm start` | Local start without watch (production runs on Vercel through the root `index.js`) |
| `npm test` | Server and front-end logic unit tests (`node --test`) |
| `npm run test:ui` | Playwright tests in WebKit at both iPad Air sizes (starts its own mock server on port 8181) |
| `npm run check:deploy -- <url>` | Runs the production checks against a deployed (or local) URL: page, headers, live data, `/api/settings` 404, and no `BART_API_KEY` in any response |

## Layout

- `index.js` (root): the Vercel entry. It default-exports the Express app and doesn't listen. `vercel.json`: region `sfo1`, `Cache-Control: no-cache`
- `server/`: Express app (`app.js` builds the app, `index.js` starts it locally) and the BART client. No settings store: settings live only in the iPad's `localStorage`, and there is no `/api/settings`
- `public/`: the board page, served as-is
- `scripts/`: dev tools that aren't part of the app (`check-deploy.js`)
- `tests/server/`, `tests/public/` (unit tests for pure `public/` modules), `tests/ui/` (`helpers.js` holds the shared fixtures), `tests/fixtures/` (real BART responses; `etd-empty.json` is hand-made)
- `docs/`: PLAN, DECISIONS, phase plans

## Agents and skills

| Agent | Owns |
|-------|------|
| `bart-backend` | `server/`, `tests/server/`, `scripts/`, root `index.js`, `vercel.json` |
| `board-ui` | `public/`, `tests/public/` |
| `qa-playwright` | Testing through Playwright MCP, `tests/ui/`. Reports problems and doesn't fix app code. |

Skills:
- `run-board`: start, stop and check the server
- `bart-api`: BART endpoints and response quirks
- `ipad-check`: the standard visual test pass
