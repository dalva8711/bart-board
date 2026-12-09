---
name: bart-api
description: Reference for the BART legacy API used by the board — endpoints, parameters, raw response shapes, quirks, fixtures, and polling etiquette. Use whenever writing or debugging code that calls or parses BART data.
---

# BART API reference

Base URL: `https://api.bart.gov/api/` — always add `&key=<BART_API_KEY>&json=y`.
Key lives in `.env` (`BART_API_KEY`). Currently BART's public test key. Never log it or send it to the browser.

## Endpoints we use
| Purpose | Request | Notes |
|---------|---------|-------|
| Real-time departures | `etd.aspx?cmd=etd&orig=EMBR` | Optional `&plat=1..4` or `&dir=n\|s`. `orig=ALL` exists — don't use it. |
| Station list | `stn.aspx?cmd=stns` | 50 stations. Cache 24h. Has `gtfs_latitude`/`gtfs_longitude` (for sunrise/sunset). |
| Service advisories | `bsa.aspx?cmd=bsa` | Phase 6. Server cache 60 s. |
| Elevator status | `bsa.aspx?cmd=elev` | Phase 6 (opt-in on the board). Server cache 5 min. |

## Raw `etd` shape (see `tests/fixtures/etd-embr.json`)
```
root.date "12/07/2026", root.time "09:05:03 PM PST"
root.station[0] = { name, abbr, etd: [
  { destination: "Antioch", abbreviation: "ANTC", limited: "0",
    estimate: [ { minutes: "2" | "Leaving", platform: "2", direction: "North"|"South",
                  length: "9", color: "YELLOW", hexcolor: "#ffff33",
                  bikeflag: "1", delay: "333", cancelflag: "0", dynamicflag: "0" } ] } ] }
```

## Quirks — handle all of these
- **Every value is a string.** Convert `minutes`, `length`, `platform`, `delay` to numbers; flags `"0"/"1"` to booleans.
- `minutes` may be **`"Leaving"`** → `minutes: 0, leaving: true`.
- `delay` is in **seconds** (`"333"` ≈ 6 min).
- Defensive: treat any field that could be an array as "object or array" and wrap single objects.
- No trains (late night): station has **no `etd`** key (see hand-made `etd-empty.json`; replace with a real capture after ~1am).
- Errors come back with **HTTP 200**: `root.message.error.text` e.g. `"Invalid orig"` (`etd-error.json`). Always check for it.
- `root.time` is Pacific time with a zone abbreviation; prefer server receive time for "updated at".
- **`bsa`/`elev` shape:** `root.bsa` is an array (or a single object) of `{ "@id", station, type, description:{"#cdata-section"}, sms_text, posted, expires }`. `station` is `"BART"` for system-wide.
- **`bsa` "no advisory" placeholder:** one entry with `station:""` and description `"No delays reported."` (see hand-made `bsa-none.json`). It is not an advisory.
- **`elev` text:** one entry whose description reads `"There are 2 elevators out of service at this time: DUBL: Station; MCAR: Station - Richmond/Bay Point"`. The list after `at this time:` holds `;`-separated `ABBR: location` items. No outages -> no colon list.

## Normalized API (what the browser gets; implemented in `server/normalize.js`, `server/app.js`)
`GET /api/departures/:abbr` (case-insensitive, validated against the station list) ->
```
{ station:{abbr,name}, updatedAt:"UTC ISO (server receive time)", serverTime:"UTC ISO now", stale:false,
  platforms:[{ platform:1, directions:["South"], departures:[
    { destination, destinationAbbr, minutes:6, leaving:false, cars:6, line:"BLUE", color:"#0099cc",
      bikes:true, delayMinutes:0, delayed:false, cancelled:false, limited:false } ] }] }
```
- `"Leaving"` -> `minutes:0, leaving:true`. `delayMinutes = round(delay/60)`; BART's `minutes` already include delay.
- Departures sorted by minutes then destination; platforms by number. No trains -> `platforms:[]`, `stale:false`.
- `stale:true` = BART failed, last good payload with its original `updatedAt`. Estimates with unparseable minutes/platform are dropped.
- Errors (JSON `{error}`): `404 unknown_station`, `502 upstream_unavailable` (no earlier data), `404 not_found` (other /api paths).
`GET /api/stations` -> `{ stations:[{abbr,name,city,lat,lon}] sorted by name, updatedAt }` (`updatedAt:null` if served from the bundled `server/data/stations.json` snapshot).
`GET /api/health` -> `{ ok, version, mock, time, upstream:{lastSuccessAt,lastErrorAt,lastError} }` (`lastError` is a short code: `timeout`, `network`, `http_5xx`, `bart_error`, ...).
Server behavior: ETD cache 20 s per station with coalescing; after a failure the next upstream attempt waits 20 s; client timeout 5 s, one retry after 500 ms on network/timeout/5xx only.
`GET /api/advisories` -> `{ advisories:[{ id:"560"|null, station:"BART", type:"DELAY"|null, text, posted:string|null }], updatedAt, serverTime, stale }`.
- `text` = trimmed description CDATA. "No delays reported" (any case, optional period), empty text or no `bsa` -> `advisories:[]`. Cache 60 s.
`GET /api/elevators` -> `{ outages:[{ station:"DUBL"|null, text:"Station" }], updatedAt, serverTime, stale }`.
- `station` is set only when the item's ABBR is in the station list (then `text` = the location); otherwise `station:null` and `text` = the whole item. No outages -> `outages:[]`. Cache 5 min.
- Both: coalesced, last good copy with `stale:true` on failure, 60 s failure back-off, `502 upstream_unavailable` with no earlier data. Not reported in `/api/health` (its `upstream` covers etd/stations only).
Mock mode (`--mock`): `etd-<abbr>.json` if present (EMBR), else `etd-empty.json`; `bsa.json` and `elev.json` for the extras; no network.

## Fixtures (`tests/fixtures/`)
`etd-embr.json` (real, daytime) · `etd-empty.json` (hand-made) · `etd-error.json` (real) · `stations.json` (real) · `bsa.json` (real, one active advisory) · `bsa-none.json` (hand-made, "No delays reported.") · `elev.json` (real, two outages).
Capture more: `curl -s "https://api.bart.gov/api/etd.aspx?cmd=etd&orig=XXXX&key=$KEY&json=y" -o tests/fixtures/etd-xxxx.json`, then check it contains no key.

## Etiquette
At most one upstream `etd` call per station every ~20 s (server cache + request coalescing). BART updates roughly every 30 s; faster polling gains nothing.
