# BART Board

A live BART departure board served from a Windows desktop on the home network and shown
full-screen on an iPad Air (iOS 27, landscape) locked in Guided Access. The full roadmap is in
`docs/PLAN.md`, and decisions are recorded in `docs/DECISIONS.md`.

## Rules

1. **Plan before every phase.** Never start building a phase of `docs/PLAN.md` without an approved plan:
   1. **Plan** in plan mode: re-read PLAN.md, DECISIONS.md and the previous `docs/phases/PHASE-<N>.md`, look at the code, check library docs with Context7, then write `docs/phases/PHASE-<N>.md` (scope, files, agent assignments and order, contracts, test plan, risks and questions).
   2. **Approve:** show the plan and wait for the user. Write no code before approval.
   3. **Build** with the agents. If the plan proves wrong, stop, update the plan file and check in again.
   4. **Verify:** `npm test`, `npm run test:ui`, a `qa-playwright` pass (for UI changes) and `/code-review`.
   5. **Close out:** add an Outcome section to the phase file, tick the boxes in PLAN.md and commit.
2. **No clutter.** The board shows departures and nothing else by default. No visible buttons or chrome. Settings sit behind a hidden long-press. Any extra feature is off by default or auto-hides.
3. **Must run on Windows and macOS.** Development happens on a Mac, but production is Windows.
   - npm scripts are plain `node ...` commands: no `&&` chains, `rm -rf`, `VAR=x cmd` or bash.
   - Build paths with `node:path` (never by joining strings with `/`).
   - Ops scripts are PowerShell (`scripts/*.ps1`).
4. **Display target:** iPad Air, Safari/WebKit on iOS 27, **landscape only** (1180×820 primary, 1366×1024 secondary). Modern JS and CSS are fine. Vanilla JS with no build step.
5. **Never show invented data.** Show only what BART returned, and mark it stale if it's old.
6. **Secrets:** never commit `.env`, and never log or return the BART API key to the browser.
7. **Minimal dependencies.** Runtime uses Express 5 only. Prefer Node built-ins (`fetch`, `node:test`, `--env-file`, `--watch`).

## Commands

| Command | What it does |
|---------|--------------|
| `npm run dev` | Server with auto-restart on http://127.0.0.1:8080, live BART data |
| `npm run mock` | Same, but serves `tests/fixtures/` instead of calling BART |
| `npm start` | Production start (no watch) |
| `npm test` | Server and front-end logic unit tests (`node --test`) |
| `npm run test:ui` | Playwright tests in WebKit at both iPad Air sizes (starts its own mock server on port 8181) |

## Layout

- `server/`: Express app (`app.js` builds the app, `index.js` starts it), the BART client, and the settings store (`data/settings.json`, git-ignored, created on first save; `--mock` keeps settings in memory)
- `public/`: the board page, served as-is
- `tests/server/`, `tests/public/` (unit tests for pure `public/` modules), `tests/ui/` (`helpers.js` holds the shared fixtures, including the per-test `/api/settings` stub), `tests/fixtures/` (real BART responses; `etd-empty.json` is hand-made)
- `docs/`: PLAN, DECISIONS, phase plans

## Agents and skills

| Agent | Owns |
|-------|------|
| `bart-backend` | `server/`, `tests/server/` |
| `board-ui` | `public/`, `tests/public/` |
| `qa-playwright` | Testing through Playwright MCP, `tests/ui/`. Reports problems and doesn't fix app code. |

Skills:
- `run-board`: start, stop and check the server
- `bart-api`: BART endpoints and response quirks
- `ipad-check`: the standard visual test pass
