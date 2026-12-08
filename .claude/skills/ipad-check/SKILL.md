---
name: ipad-check
description: The standard Playwright MCP visual QA pass for the BART board at iPad Air landscape sizes in light and dark mode — viewports, screenshot naming, and what to check. Use whenever verifying a UI change.
---

# iPad visual check

## Setup
1. Make sure the server is running (`run-board` skill; prefer `npm run mock`).
2. `browser_navigate` → `http://127.0.0.1:8080/` (add `?station=XXXX` etc. as the phase plan requires).

## Matrix — cover every cell
| Viewport | `browser_resize` | Themes (`browser_emulate_media` colorScheme + the app's own theme setting once it exists) |
|----------|------------------|------|
| iPad Air 11" landscape (primary) | 1180 × 820 | light, dark |
| iPad Air 13" landscape | 1366 × 1024 | light, dark |
| Portrait sanity (should show "rotate to landscape") | 820 × 1180 | one theme is enough |

Note: the Playwright MCP browser may be Chromium; `npm run test:ui` covers WebKit. Flag anything that could differ in Safari.

## Screenshots
Save as `screenshots/phase<N>-<state>-<width>-<theme>.png`, e.g. `screenshots/phase2-board-1180-dark.png`. The `screenshots/` folder is git-ignored.

## Check each screenshot for
- [ ] Nothing overflows or scrolls; no clipped/truncated destination names or times
- [ ] Readable from across a room (large type, strong contrast — line colors legible on both themes, esp. yellow on light)
- [ ] No clutter: no visible controls beyond what the phase plan allows
- [ ] Correct state shown (loading / departures / empty / stale-offline)

## Always also check
- `browser_console_messages` — zero errors/warnings from our code
- `browser_network_requests` — no failed requests; polling interval matches the plan (not faster)
- Failure behavior: block or stop `/api/*` and confirm the stale/offline indicator appears within one poll

## Report
Acceptance check → PASS/FAIL with screenshot paths and console evidence; then issues, most severe first.
