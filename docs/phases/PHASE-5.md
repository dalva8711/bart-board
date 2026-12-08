# Phase 5: iPad kiosk hardening

**Status:** Built and verified in WebKit (2026-12-08). The real-iPad check is deferred until the Windows host is set up.

**Owner:** `board-ui` (+ `bart-backend` for `/api/health` build id and static cache headers) · **Verified by:** `qa-playwright` now; the real-iPad check is deferred until the Windows box is set up (you asked to finish the code first).

## Context
The board has to run unattended for weeks on an iPad in Guided Access. That means it must never go blank, must recover by itself when the server restarts, and must pick up a deploy without anyone touching the iPad. Phase 5 adds Home Screen web-app mode, blocks accidental gestures, keeps the screen awake, adds self-healing (backoff reconnect, a nightly reload, reload on a new version) and a tiny anti-burn-in shift.

## What I checked
| Check | Result |
|-------|--------|
| Gestures | `styles.css` already has `user-select: none`, `-webkit-touch-callout: none`, `touch-action: none` on `#app` (Phase 3 long-press). Missing: `overscroll-behavior: none` on html/body, `touch-action` on html/body, the WebKit `gesturestart` pinch block, and the viewport `maximum-scale`. |
| Polling | `board.js` `poll()` runs at a fixed 15 s even when offline. Offline already keeps the last data and shows a red "Offline · last update …" footer (after 10 min it switches to "No live data", per DECISIONS). |
| Health | `/api/health` returns `version` from package.json. That doesn't change when a CSS file changes, so it can't drive "a CSS deploy shows up on the iPad". |
| Static files | `express.static` defaults to `max-age=0` + ETag. Context7 confirms `setHeaders` exists. I'll set `Cache-Control: no-cache` explicitly so Safari always revalidates `board.js`/module imports after a reload. |
| Icon | `index.html` has a `data:,` placeholder. iOS needs a PNG `apple-touch-icon`. |

## Design decisions (approved)
1. **Build id = hash of `public/` contents**, computed once when the server starts → `/api/health` gains `build` (12 hex chars, sha256 of the sorted relative paths + bytes). A deploy (`git pull` + service restart, as in Phase 7) changes it. `version` stays.
2. **The client checks `/api/health` every 5 min**, and also right after the server becomes reachable again after being offline. If `build` differs from the first one it saw → reload.
3. **Never reload into a blank screen.** Any reload (new build, nightly) only happens right after a successful `/api/health` (fetched with `no-store`, 5 s timeout). If the server is down, the reload waits for the next successful check. Safari's "cannot connect" page has no way to recover, so this is the main safety rule.
4. **Nightly reload at 03:30 Pacific**, only if the page has been open ≥ 1 h (so it can't loop), with the health check from (3). Missed windows (iPad asleep) are made up on the next tick.
5. **Reconnect backoff** for `offline` (our server unreachable) only: retry after 2 s, 4 s, 8 s, 15 s, 30 s, then every 60 s (±10 % jitter). The first success goes back to the normal 15 s. The `online` event and becoming visible trigger an immediate retry. `upstream` failures (BART down, server up) keep the 15 s cadence, since the server cache already protects BART.
6. **Wake lock:** `navigator.wakeLock.request('screen')` at start, again on `visibilitychange` → visible and on `release`, and on the first `pointerdown` in case WebKit wants a user gesture. Fails silently and is never shown. The real keep-awake is iPad settings (see the runbook).
7. **Pixel shift:** the board moves by `translate(x, y)` through a fixed 9-step cycle within ±2 px, one step every 3 min, with no transition. The safe-area padding is ≥ 16 px, so nothing is clipped. Always on (nobody can see it). It's applied to `#app` only, not the settings sheet.
8. **Home Screen:** `manifest.json` (`display: standalone`, landscape, black background), `apple-mobile-web-app-capable` + `mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style: black-translucent`, `apple-mobile-web-app-title: BART`, `theme-color`. Icons: `public/icon.svg` (a simple mark: a dark rounded square with a few BART-colored bars, no logo or trademark) plus PNGs at 180/192/512. These are rendered once with Playwright from the SVG and committed. No build step and no new dependencies.
9. **Runbook** `docs/IPAD-SETUP.md`: Add to Home Screen, Auto-Lock Never, Guided Access (time limits off, touch on, Accessibility Shortcut), brightness, power. It gets used in your real-iPad check.

## Files
```
server/app.js                 computeBuild(publicDir) at createApp; /api/health adds `build`;
                              express.static setHeaders → Cache-Control: no-cache (manifest included).
tests/server/health.test.js   build present, 12-hex; changes when a file in a temp public dir changes; no-cache header.
public/kiosk.js               NEW, pure: backoffDelay(attempt, rand), isNightlyReloadDue({loadedAt, now}),
                              pixelShift(step) → {x,y}, PIXEL_STEP_MS, HEALTH_MS.
public/board.js               backoff in poll() for 'offline'; 'online' listener; health check loop + safe reload;
                              nightly reload in the tick; wake lock; pixel shift (CSS vars --shift-x/--shift-y).
public/index.html             meta tags, manifest link, apple-touch-icon, viewport maximum-scale=1.
public/styles.css             overscroll-behavior: none; touch-action on html/body; #app transform from vars.
public/manifest.json, icon.svg, icon-180.png, icon-192.png, icon-512.png   NEW.
tests/public/kiosk.test.js    NEW (backoff sequence and cap, jitter bounds, 03:30 boundary/DST/min uptime, shift cycle ±2).
tests/ui/kiosk.spec.js        NEW (qa-playwright, see Test plan).
docs/IPAD-SETUP.md            NEW runbook.  docs/DECISIONS.md  + decisions 1–7.
```

## Contracts
- `GET /api/health` → `{ ok, version, build: "a1b2c3d4e5f6", mock, time, upstream }`.
- Reload rule (client): `reloadIfSafe(reason)` = fetch health (no-store, 5 s) → ok → `location.reload()`; otherwise do nothing and retry at the next trigger.
- The client keeps `bootBuild` (the first `build` seen). It's never stored in localStorage.

## Agents and order
1. **In parallel:** `bart-backend` (server + server tests) and `board-ui` (public/, tests/public, icons; it may use Playwright from the scratchpad to render the PNGs).
2. Me: `docs/IPAD-SETUP.md` and DECISIONS while they work.
3. **`qa-playwright`:** writes `tests/ui/kiosk.spec.js` and runs the `ipad-check` pass at 1180×820 and 1366×1024, light and dark.
4. `npm test`, `npm run test:ui`, `/code-review`, fix, then close out (Outcome section, tick PLAN boxes except the real-iPad one, commit).

## Test plan (UI, WebKit, mock server 8181, `page.clock` + `page.route`)
- Meta/manifest/icons served (200, correct types); no console errors.
- Server unreachable (route aborts): last data stays and the footer goes red; retries follow the backoff timing; restoring the route recovers within ≤ 2 s of the next attempt.
- The health route returns a new `build` → the page reloads. The health route fails → no reload.
- Clock set to 03:29 with uptime ≥ 1 h → reload at 03:30. Uptime < 1 h → no reload.
- After 3 min `#app` has a transform within ±2 px; the long-press still opens settings; layout fit unchanged.
- `overscroll-behavior`/`touch-action` computed styles; a wake-lock request doesn't throw if unsupported.

## Risks / not done
- Playwright WebKit ≠ iPad Safari: wake lock, standalone mode and Guided Access only get checked on the device. That box stays **unticked** until your real-iPad run (which can also be done against the Mac with `HOST=0.0.0.0` if you want it sooner).
- iOS may ignore `maximum-scale` in a Safari tab. In standalone + Guided Access, `touch-action` and the gesturestart block cover it.
- The build hash comes from server start, so editing CSS under `npm run dev` needs a restart to trigger the reload (fine for deploys).

## Outcome (2026-12-08)
- **Built as planned.** Server: `computeBuild` + `build` in `/api/health`, `Cache-Control: no-cache` on static files. Front end: `public/kiosk.js` (pure), backoff/health/nightly/wake lock/pixel shift/gesture blocking in `board.js`, Home Screen meta tags + `manifest.json` + icons (SVG plus 180/192/512 PNGs rendered once with Playwright WebKit, full-bleed). `docs/IPAD-SETUP.md` is the run-book and the real-iPad checklist.
- **Tests:** `npm test` 137 pass (15 new in `tests/public/kiosk.test.js`, 2 new server tests). `npm run test:ui` 247 pass, 1 skipped (new `tests/ui/kiosk.spec.js` with 19 tests × 2 sizes). The QA visual pass at 1180/1366, light and dark: nothing clipped by the shift, offline state correct.
- **Changed existing test:** `board.spec.js` "dim at 3 min, nodata at 10 min, recovery…" now waits 66 s (the 60 s backoff cap + jitter). The "slow server" test now expects the ~2 s backoff retry after a 12 s timeout.
- **`/code-review` fixes:** a failed startup health check no longer lets a newer build become the baseline (it reloads once on the first good check). A reconnect check that arrives during an in-flight check is queued, not dropped. A `location.reload()` that does nothing is retried after 30 s. `computeBuild` ignores dotfiles/OS/editor junk and returns `unknown` instead of crashing if `public/` is unreadable. Wake-lock re-requests back off, and the gesture fallback stays until a lock is held. Home Screen storage/`start_url` caveat added to the run-book.
- **Known behavior:** a page loaded between 03:00 and 03:30 does its nightly reload at about 04:00 (the ≥ 1 h uptime guard, then a made-up missed window). Harmless.
- **Not done:** the real-iPad Guided Access run (wake lock, standalone mode and gestures on the device). The PLAN box stays open until then.
