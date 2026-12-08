---
name: run-board
description: How to start, stop, and check the BART board server (live or mock data) on macOS or Windows. Use before any manual or Playwright MCP testing of the app.
---

# Running the BART board

## Start
| Purpose | Command | URL |
|---------|---------|-----|
| Dev, live BART data, auto-restart | `npm run dev` | http://127.0.0.1:8080 |
| Dev, fixture data (deterministic) | `npm run mock` | http://127.0.0.1:8080 |
| Production (no watch) | `npm start` | `HOST`/`PORT` from `.env` |

Run the server in the background (Bash `run_in_background: true`) so you can keep working; you'll be notified if it exits.

## Is it already running?
- `curl -s http://127.0.0.1:8080/api/health` → `{"ok":true,"version":"…","mock":true|false,…}`
- If port 8080 is busy and it's not our server: macOS `lsof -i :8080`, Windows `Get-NetTCPConnection -LocalPort 8080`.

## Stop
- Stop the background task you started (TaskStop), or Ctrl+C in a terminal.
- Don't kill processes you didn't start without asking the user.

## Config
- `.env` (copy from `.env.example`): `BART_API_KEY`, `PORT` (8080), `HOST` (`127.0.0.1` dev; `0.0.0.0` on the Windows host).
- `--mock` flag serves `tests/fixtures/` instead of calling BART.

## Tests
- `npm test` — server unit tests.
- `npm run test:ui` — Playwright (WebKit, 1180×820 and 1366×1024). Starts its own mock server on **port 8181**, so it does not conflict with a dev server on 8080.

## Logs
Dev: the server's stdout (background task output). Windows service logs: see `docs/RUNBOOK.md` (Phase 7).
