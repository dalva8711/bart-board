# Phase 1: BART data service (backend)

**Status:** Built and verified (2026-12-07). Live-BART and Windows checks pending (see Outcome).
**Owner:** `bart-backend`
**Goal:** the server fetches, normalizes, caches and serves BART departures and stations, keeps serving the last good data (marked stale) when BART fails, and has a fixture-backed mock mode for UI work.


## Context / what I checked (2026-12-07)

| Check | Result |
|-------|--------|
| Current server | `server/app.js` has `createApp({ mock })` with only `/api/health` plus static files. `server/index.js` reads `PORT`, `HOST`, `--mock`. |
| Tests | `tests/server/health.test.js` (3 tests) starts the app on port 0. `tests/ui/smoke.spec.js` runs against `--mock` on 8181. |
| Fixtures | `etd-embr.json` (real, every value a string, `delay` in seconds), `etd-empty.json` (hand-made: station with no `etd`, `message.warning`), `etd-error.json` (HTTP 200 with `root.message.error.text`), `stations.json` (50 stations, with `gtfs_latitude/longitude`). |
| Express 5 (Context7) | Route handlers can be `async`: a rejected promise goes to the error middleware, so no wrapper is needed. `app.param(fn)` and `req.param()` are gone (we use `req.params`). |
| Node 26 | Built-in `fetch` + `AbortSignal.timeout(ms)` handle the 5 s timeout. No new dependencies. |

## Scope

**In:** every Phase 1 item in PLAN.md (client with timeout and retry, normalization, cache and coalescing, stale fallback, the 3 endpoints, station validation, mock mode, unit tests).
**Deferred:** advisories/elevators (Phase 6), settings storage (Phase 3), version-change reload (Phase 5 uses the existing `version` in `/api/health`).

## Files

```
server/bart-client.js     fetchEtd(abbr), fetchStations(): builds URL with URLSearchParams, 5 s timeout,
                          1 retry after 500 ms on network error / timeout / HTTP 5xx only. Throws on
                          BART's HTTP-200 error message (no retry). Never puts the key in errors or logs.
server/normalize.js       Pure functions: normalizeEtd(raw, station), normalizeStations(raw).
server/cache.js           createCache({ ttlMs, now }): get(key, loader) with TTL, coalescing of
                          concurrent loads, last-good fallback (stale) and failure back-off.
server/sources.js         liveSource({ apiKey, fetch }) and mockSource(fixturesDir): same interface
                          { etd(abbr), stations() } returning raw BART JSON.
server/data/stations.json Snapshot of the station list (copy of the fixture), used only if BART's
                          station list can't be fetched at all (so validation still works at boot).
server/app.js             createApp({ mock, source, now }): wires routes; options exist so tests can inject.
server/index.js           Passes BART_API_KEY; warns (without printing it) if it's missing in live mode.
tests/server/normalize.test.js   every fixture → expected shape
tests/server/cache.test.js       TTL, coalescing, stale fallback, back-off (fake clock)
tests/server/client.test.js      timeout, retry rules, BART error body, key never leaks
tests/server/api.test.js         endpoints end-to-end with an injected fake source
tests/server/health.test.js      kept; extended for the new health fields
.claude/skills/bart-api/SKILL.md  add the normalized contract below
```

## Contracts

### `GET /api/departures/:abbr` → 200
```json
{
  "station": { "abbr": "EMBR", "name": "Embarcadero" },
  "updatedAt": "2026-12-08T05:07:17.000Z",
  "serverTime": "2026-12-08T05:07:30.000Z",
  "stale": false,
  "platforms": [
    {
      "platform": 1,
      "directions": ["South"],
      "departures": [
        { "destination": "Daly City", "destinationAbbr": "DALY", "minutes": 6, "leaving": false,
          "cars": 6, "line": "BLUE", "color": "#0099cc", "bikes": true,
          "delayMinutes": 0, "delayed": false, "cancelled": false, "limited": false }
      ]
    }
  ]
}
```
- `"Leaving"` → `minutes: 0, leaving: true`. Every number is a number, every flag a boolean, every list an array (single objects are wrapped).
- One departure per BART estimate. Departures sorted by `minutes` (ties: destination name). Platforms sorted by number.
- `delayMinutes = round(delay / 60)`, `delayed = delayMinutes > 0`. BART's `minutes` already include the delay, so it's **not** added again.
- `updatedAt` = when the server received the data (UTC ISO). `serverTime` = now, so the iPad can work out the data's age even if its clock is off.
- No trains → `platforms: []`, `stale: false` (it's real, current data).
- `stale: true` = BART failed and this is the last good payload with its original `updatedAt`.
- Station names come from the station list (consistent with `/api/stations`).

Errors (all JSON `{ "error": "<code>" }`):
- `404 unknown_station`: input isn't `^[A-Za-z0-9]{4}$` or isn't in the station list. Input is upper-cased first. Nothing unvalidated reaches BART.
- `502 upstream_unavailable`: BART failed and there's no earlier good data for that station.
- Any other `/api/*` path → `404 not_found` (JSON, not the static 404).

### `GET /api/stations` → 200
`{ "stations": [{ "abbr": "12TH", "name": "12th St./Oakland City Center", "city": "Oakland", "lat": 37.803768, "lon": -122.27145 }], "updatedAt": "..." }`, sorted by name. Cached 24 h, falls back to last good, then to `server/data/stations.json`.

### `GET /api/health` → 200
Existing `{ ok, version, mock, time }` plus `upstream: { lastSuccessAt, lastErrorAt, lastError }` (`lastError` is a short code like `timeout`, never a URL or the key).

### Cache behavior
- ETD TTL **20 s** per station. Concurrent requests for the same station share one upstream call.
- After a failure, the next upstream attempt for that station waits a full TTL (stale data is served meanwhile), so BART is never hit more than once per ~20 s per station, even while it's down.
- Worst case for one request: 5 s + 0.5 s + 5 s ≈ 10.5 s, below the UI's 15 s poll.

### Mock mode (`--mock`)
- `stations()` → `tests/fixtures/stations.json`.
- `etd(abbr)` → `tests/fixtures/etd-<abbr>.json` if it exists (today only EMBR), otherwise `etd-empty.json`. So `EMBR` gives a full board and any other valid station gives the "no trains" state for Phase 2 tests.
- Mock mode never makes network calls.

## Agents and order

All work is `bart-backend` (no `public/` changes, so `board-ui` isn't needed). Done in one agent run, in this order, tests alongside each step:
1. (Done by the main session) This plan is saved as `docs/phases/PHASE-1.md`.
2. `normalize.js` + `normalize.test.js` (pure, from fixtures).
3. `cache.js` + `cache.test.js` (fake clock, fake loader).
4. `bart-client.js` + `sources.js` + `client.test.js` (injected fake `fetch`).
5. Routes in `app.js`, `index.js` changes, `api.test.js`, health test update.
6. Update the `bart-api` skill with the normalized contract.

Then I (main session) run verification. `qa-playwright` only confirms the existing smoke spec still passes, since the page doesn't change.

## Test plan → acceptance checks

| Acceptance check | How it's proven |
|------------------|-----------------|
| Normalization (all fixtures) | `normalize.test.js`: `etd-embr` (types, `Leaving`, sorting, grouping, delay rounding, single-object wrap via a trimmed variant built in the test), `etd-empty` → `platforms: []`, `etd-error` → throws a typed error, `stations` → 50 entries with numeric lat/lon. |
| Caching + coalescing | `cache.test.js`: 2 calls within TTL → 1 load; 5 parallel calls → 1 load; after TTL → new load. |
| Stale fallback | `cache.test.js` + `api.test.js`: success then failure → 200, `stale: true`, original `updatedAt`; failure with no history → 502. Back-off: no second upstream attempt within TTL after a failure. |
| Timeout / retry | `client.test.js`: hanging fetch aborts at the timeout (short timeout injected); 5xx and network errors retry once; 4xx and BART error body don't retry. |
| Bad input | `api.test.js`: `xx`, `EMBRX`, `../x`, `ZZZZ` → 404 and the fake source is never called; `embr` works. Unknown `/api/foo` → JSON 404. |
| Key never leaks | Test with a sentinel key: absent from every response body and from captured `console` output, including on errors. |
| `curl /api/departures/EMBR` returns normalized JSON | Manual: `npm run dev`, then `curl` it (live BART) and `npm run mock` + `curl` (fixture). |
| No network → `stale: true` | Unit tests above, plus a manual check: `npm run dev`, curl EMBR, turn off Wi-Fi, wait 20 s, curl again → `stale: true`. |
| Nothing else broke | `npm test` and `npm run test:ui` both pass. |
| Review | `/code-review` on the phase diff. |

## Risks and open questions

1. **Mock data for stations other than EMBR** shows the empty state (above). The alternative is to reuse EMBR's trains under any station name, but that would be showing data BART didn't return for that station, so I recommend the empty state.
2. **Station-list snapshot** in `server/data/stations.json` means validation still works if BART is down when the server boots. It's a one-time copy of real BART data. Stations rarely change, and the live list replaces it as soon as BART answers.
3. `updatedAt` is in UTC (`...Z`) rather than the `-08:00` example in PLAN.md. Same instant, and easier to parse. The UI shows local time.
4. Still pending from Phase 0 (your step): `npm test` on the Windows desktop. It would be good to do this before Phase 1 is closed out, since this phase adds the first real file-path code (`fixturesDir`, `server/data`).

## Close-out
Outcome section in `docs/phases/PHASE-1.md`, tick the Phase 1 boxes in `docs/PLAN.md`, add decisions (UTC `updatedAt`, mock mapping, station snapshot) to `docs/DECISIONS.md`, commit.


## Outcome

Built by `bart-backend` as planned, no deviations needing a decision.

**Verified:** `npm test` 42/42, `npm run test:ui` 2/2, and `curl` against `--mock`: EMBR gives a full board, 12TH gives `platforms: []`, `ZZZZ` gives `404 unknown_station`, and `/api/health` includes `upstream`.

**Small choices beyond the plan:** `server/errors.js` (`BartError`); the client is a factory `createClient({ apiKey, fetch, timeoutMs, retryDelayMs })`; the stations cache backs off 60 s on failure; a failed ETD with no history also backs off 20 s; mock `etd(abbr)` re-validates the abbreviation before building a path; unparseable estimates are dropped (`cars` becomes `null`).

**Code review (5 nits, none fixed):**
1. Staleness is only the `stale` flag plus `updatedAt`; the UI (Phase 2) must use `serverTime - updatedAt` to show data age.
2. If `server/data/stations.json` is missing/corrupt and BART is down at boot, `getStations` can throw (500). Consider loading the snapshot once at startup.
3. All upstream errors map to `502 upstream_unavailable`; the cause is only in `/api/health` `lastError`.
4. Add a test that errors never contain the API key (current code is safe).
5. Retry uses a fresh 5 s timeout, so the worst case is about 10.5 s (accepted in this plan, below the 15 s poll).

**Still open (user):** live check (`npm run dev`, curl EMBR), Wi-Fi-off `stale: true` check, and `npm test` on the Windows desktop (also pending from Phase 0).
