---
name: run-board
description: How to start, stop, and check the BART board server (live or mock data) locally, and check the Vercel deployment. Use before any manual or Playwright MCP testing of the app.
---

# Running the BART board

## Start
| Purpose | Command | URL |
|---------|---------|-----|
| Dev, live BART data, auto-restart | `npm run dev` | http://127.0.0.1:8080 |
| Dev, fixture data (deterministic) | `npm run mock` | http://127.0.0.1:8080 |
| Local, no watch | `npm start` | `HOST`/`PORT` from `.env` |

Run the server in the background (Bash `run_in_background: true`) so you can keep working; you'll be notified if it exits.

## Is it already running?
- `curl -s http://127.0.0.1:8080/api/health` → `{"ok":true,"version":"…","mock":true|false,…}`
- If port 8080 is busy and it's not our server: `lsof -i :8080`.

## Stop
- Stop the background task you started (TaskStop), or Ctrl+C in a terminal.
- Don't kill processes you didn't start without asking the user.

## Config
- `.env` (copy from `.env.example`): `BART_API_KEY`, `PORT` (8080), `HOST` (`127.0.0.1`; `0.0.0.0` only to test from the iPad on the LAN).
- Vercel: `BART_API_KEY` is a project environment variable. `VERCEL_DEPLOYMENT_ID` (set by Vercel) becomes the `build` id in `/api/health`.
- `--mock` flag serves `tests/fixtures/` instead of calling BART.

## Tests
- `npm test` — server unit tests.
- `npm run test:ui` — Playwright (WebKit, 1180×820 and 1366×1024). Starts its own mock server on **port 8181**, so it does not conflict with a dev server on 8080.

## Logs
Dev: the server's stdout (background task output). Production: Vercel dashboard → the project → Logs.

## Production (Vercel, from Phase 7)
- Entry: the root `index.js` default-exports the app. `public/` is served by the CDN, and `vercel.json` sets the region (`sfo1`) and `Cache-Control: no-cache`.
- Check: `npm run check:deploy -- https://<project>.vercel.app` runs every production check (it reads `BART_API_KEY` from `.env` for the leak scan). The same works against a local `npm start` at `http://127.0.0.1:8080`. Quick look: `curl -s https://<project>.vercel.app/api/health`. A new deploy shows a new `build`.
- If live BART calls fail only on Vercel (Node 26 `fetch` uses HTTP/2 there): set `VERCEL_FETCH_DISABLE_H2=1` in the project env vars and redeploy.
- Deploys happen on push to `main` (Git integration). Don't deploy or link a Vercel project outside Phase 7 unless the user asks.
