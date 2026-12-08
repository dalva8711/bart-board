# Decisions

| Date | Decision | Why |
|------|----------|-----|
| 2026-12-07 | Display is an **iPad Air on iOS 27**, **landscape only** | It's the user's spare device. With a current Safari, no old-browser workarounds are needed. |
| 2026-12-07 | Server host is a **Windows desktop** (always on). Development happens on macOS. | That's the user's always-on machine. All code and scripts must be cross-platform. |
| 2026-12-07 | Default theme is **Auto: dark from sunset to sunrise** | User preference. Computed from the station's `gtfs_latitude`/`gtfs_longitude`. |
| 2026-12-07 | Code reaches Windows through a **private GitHub repo** | Updating is just `git pull` (Phase 7 `update.ps1`). |
| 2026-12-07 | Use **BART's public test key** for now | Approved by the user. Swap in a personal key in `.env` whenever they like. |
| 2026-12-07 | **Express 5** is the only runtime dependency; Node built-ins for env, watch, test and fetch | Fewer parts to break on an unattended box. |
| 2026-12-07 | `HOST` defaults to `127.0.0.1`; the Windows `.env` sets `0.0.0.0` | Not exposed on the network during development. |
| 2026-12-07 | Playwright tests run in **WebKit** on port 8181 against mock data | WebKit matches iPad Safari. Mock data keeps tests deterministic and lets them run while the dev server is up. |
| 2026-12-07 | Every phase starts with a written, approved plan (`docs/phases/PHASE-<N>.md`) | User requirement. |
| 2026-12-07 | `updatedAt` is UTC ISO (`...Z`); `serverTime` is sent too | Same instant as an offset time, easier to parse. The UI can compute data age even if the iPad clock is off. |
| 2026-12-07 | Mock mode: `etd-<abbr>.json` if present (only EMBR), else `etd-empty.json` | Never shows trains BART didn't return for that station. Gives Phase 2 an empty-state to test. |
| 2026-12-07 | `server/data/stations.json` snapshot is a fallback for station validation | Validation still works if BART is down at boot. Served with `updatedAt: null`; the live list replaces it. |
| 2026-12-07 | An estimate with unparseable `minutes`/`platform` is dropped, not defaulted | Rule 5: never show invented data. |

## BART API notes (observed 2026-12-07)

- All values are strings (`"minutes":"2"`, `"length":"9"`). `minutes` can be `"Leaving"`.
- `delay` is in **seconds**.
- An invalid station returns `root.message.error.text` (`"Invalid orig"`) with HTTP 200.
- Advisories (`bsa`) return an array, even when there's only one advisory.
- The API key doesn't appear in responses, so fixtures are safe to commit.
