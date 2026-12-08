# Phase 4: Themes: Dark, Light, Auto

**Status:** Built and verified (2026-12-08). Real-iPad check is Phase 5.
**Owner:** `board-ui` (+ `bart-backend` for the settings schema and station coordinates) · **Verified by:** `qa-playwright`
**Goal:** the board switches between a dark and a light theme on its own, by default dark from sunset to sunrise at the selected station. The user can also pick Light, Dark, a fixed schedule, or Follow system from the hidden settings sheet. Theme changes fade smoothly and never flash. An optional extra-dim night palette is available but off by default.

## Context / what I checked (2026-12-08)

| Check | Result |
|-------|--------|
| Tokens | `public/styles.css` keeps every color in one dark `:root` token set (with sheet tokens), so a light theme is just a second set. `index.html` has `<meta name="color-scheme" content="dark">`. |
| Settings | Schema v1 = `{ station, platform, direction, timesPerRow }`, with **exactly** those 4 keys required by the client `validate()` (`public/settings.js`), the server `validateSettings()` (`server/settings.js`) and the UI-test fake store (`tests/ui/helpers.js`). Adding `theme` touches all three. Stored copies saved before Phase 4 have no `theme`. |
| Coordinates | `/api/stations` has `lat`/`lon`, but the board only loads the station list when the sheet opens. `/api/departures/:abbr` already looks the station up (`server/app.js`) and sends only `{ abbr, name }`, so adding `lat`/`lon` there is a one-line backend change. |
| Time zone | `formatClock` (`public/model.js`) uses `America/Los_Angeles` explicitly, so the board doesn't depend on the iPad's time zone. Theme times will use the same zone. |
| Tick | `board.js` already runs `update()` every 1 s, so theme checks happen within 1 s of a boundary (stricter than PLAN's "every minute"). |
| Playwright (Context7) | `page.clock.install({ time })` / `setSystemTime` / `runFor` to fake the time; `page.emulateMedia({ colorScheme })` for Follow system. |
| No CSP headers | A small classic `<script>` in `<head>` is allowed (needed for no-flash, see below). |

## Decisions made with the user
- **Night dim is included, off by default.** It's a "Dim late at night" toggle. When it's on and the dark theme is showing, a lower-contrast palette is used from 23:00 to 05:00 Pacific.
- **Schedule times use −/+ buttons in 30-minute steps** (no native time picker inside the kiosk).

## Scope
**In:** every Phase 4 item in PLAN.md, including the optional night palette (off by default).
**Not done:**
- Changing the iPad's real brightness (there's no web API for it). The night palette is the only way to dim.
- Theme changes made on another device show up on the next page load (same as other settings in Phase 3; Phase 5's reload covers it).

## Files

```
server/settings.js             validateSettings accepts an optional `theme` (validated; missing → DEFAULT_THEME).
                               Output always includes theme.
server/app.js                  /api/departures station object gains lat, lon (from the station list).
tests/server/settings.test.js  + theme validation, migration of a 4-key stored copy, PUT without theme.
tests/server/api.test.js       + departures station has numeric lat/lon.
public/sun.js                  NEW, pure. sunTimes(date, lat, lon) → { sunrise: Date|null, sunset: Date|null,
                               polar: 'day'|'night'|null } using the NOAA solar formulas (no API).
public/theme.js                NEW, pure. DEFAULT_THEME, validateTheme(t), laMinutes(date), laDate(date),
                               resolveTheme({ theme, now, coords, systemDark })
                               → { theme: 'light'|'dark', night: boolean, nextChange: Date|null }.
public/theme-boot.js           NEW, classic (not module) script in <head>: applies the last resolved theme from
                               localStorage before first paint, so a light-theme reload never flashes dark.
public/settings.js             Schema gains `theme`; validate/loadLocal fill DEFAULT_THEME when missing;
                               parseUrlOverrides gains ?theme=sun|light|dark|schedule|system.
public/board.js                applyTheme() on every tick, on settings change, on prefers-color-scheme change and
                               on visibilitychange. Coords from the current payload. Saves the last resolved theme.
public/panel.js                Theme section: mode buttons, schedule steppers, night toggle, status line.
public/index.html              theme-boot.js in <head>; Theme section in the sheet <template>; meta color-scheme.
public/styles.css              Light token set, night token set, fade rule, Theme section styles.
tests/public/sun.test.js       NEW.  tests/public/theme.test.js  NEW.  tests/public/settings.test.js  + theme.
tests/ui/helpers.js            DEFAULTS and the fake store's validSettings learn `theme`.
tests/ui/theme.spec.js         NEW (see the Test plan).
```

## Contracts

### Settings: `theme` key
```js
theme: {
  mode: "sun" | "light" | "dark" | "schedule" | "system",  // default "sun"
  darkFrom: "19:00",   // "HH:MM", minutes 00 or 30, 24 h, Pacific time
  darkTo:   "07:00",   // same rules; must differ from darkFrom
  nightDim: false,
}
```
- **Migration:** `theme` is **optional** on input everywhere (client `validate`, server `validateSettings`, the fake store). If it's missing, `DEFAULT_THEME` is used. If it's present, all 4 sub-keys are required and unknown sub-keys are rejected. The output always includes `theme`. This way the 4-key copies already in `localStorage` and `data/settings.json` keep working, and a stale tab sending 4 keys isn't rejected and reverted. Unknown top-level keys are still rejected.
- `darkFrom`/`darkTo` are kept even when the mode isn't `schedule`, so switching back restores them.
- Body limit stays 2 kb (a full settings object is ~200 bytes).

### Departures payload
`station: { abbr, name, lat, lon }`. `lat`/`lon` are numbers from the station list (the bundled snapshot fallback has them too). This is additive, so nothing existing breaks.

### URL override
`?theme=light|dark|sun|schedule|system` overrides `theme.mode` for one page load and is not saved by loading the page, like the other overrides. Handy for screenshots and tests. A panel tap follows the Phase 3 rule: it saves what's shown (including the overridden mode) plus the change, then drops the query string.

### Resolving the theme (`resolveTheme`, pure)
| Mode | Dark when |
|------|-----------|
| `sun` | now < today's sunrise or now ≥ today's sunset. "Today" is the Pacific calendar date. Sunrise and sunset come from `sunTimes` at the station's `lat`/`lon`. A polar day/night result means always light/dark (never happens in the Bay Area, but handled). |
| `schedule` | Pacific minute-of-day is in `[darkFrom, darkTo)`. When `darkFrom > darkTo` the range crosses midnight (e.g. 19:00 → 07:00). |
| `system` | `matchMedia('(prefers-color-scheme: dark)')` matches. |
| `light` / `dark` | always / never light. |

- **Coordinates:** taken from the current departures payload. Before the first payload (or if it lacks coordinates), EMBR's coordinates (37.7929, −122.3971) are used. Across all of BART that changes sunset by at most ~3 min, and the boot script has already applied the last theme anyway.
- `night` = `nightDim && theme === 'dark' &&` Pacific time in `[23:00, 05:00)`.
- `nextChange` is the next instant the result flips (for the sheet's status line), or `null` for light/dark/system.
- Sun times are cached per (Pacific date, coords), so the 1 s tick costs almost nothing.

### Applying it (DOM)
- `document.documentElement.dataset.theme = 'light' | 'dark'`, and `data-night` is present only while the night palette is on. CSS: `:root` is dark (as today); `:root[data-theme="light"]` and `:root[data-theme="dark"][data-night]` override the tokens and set `color-scheme`.
- **Fade:** when the theme changes after the first apply, `data-theme-fading` is set on `<html>` for ~700 ms. While it's set, `:root[data-theme-fading] *` transitions `background-color`, `color`, `border-color` and `box-shadow` over 600 ms (it keeps `#board`'s opacity transition). There's no fade on first load, and none with `prefers-reduced-motion: reduce`.
- **No flash:** after each apply, board.js writes `localStorage["bartBoard.theme.last"] = { theme, night }`. `theme-boot.js` (a classic script in `<head>`, wrapped in try/catch) applies it before first paint. Then board.js resolves the real theme on its first run, without a fade.
- Line colors: light theme bars get a solid dark outline (≥ 3:1 against white) so yellow (`#ffff33`) and white bars stay visible. Line colors themselves are never changed.

### Theme tokens
- **Dark:** today's set, except `--text-dim` is raised from `#6b7480` (≈ 4.3:1 on black) to ≥ 4.5:1.
- **Light:** white board (`--bg: #ffffff`), near-black text, greys, and amber/red status colors darkened enough to reach ≥ 4.5:1 on white. Sheet tokens included.
- **Night:** dark set with text pulled down (e.g. `--text` ≈ `#a0a0a0`), bars at reduced brightness, every text token still ≥ 4.5:1. It's dimmer overall but still readable.

### Settings sheet: Theme section (left column, after "Times per row")
- **Theme:** 5 buttons in the 3-column grid used by Filter: `Auto (sun)` · `Light` · `Dark` · `Schedule` · `System`.
- **Schedule row** (shown only in Schedule mode): `Dark from  [−] 7:00 PM [+]` and `until  [−] 7:00 AM [+]`, in 30-min steps that wrap around midnight. A step that would make the two times equal skips one more step. Each button is ≥ 56 px.
- **Dim late at night:** `Off` · `On` buttons.
- **Status line** (muted, small): e.g. "Dark now · light at 7:12 AM" (sun/schedule), "Following the iPad setting" (system).
- Every tap applies and saves right away (Phase 3 rule). The left column already scrolls, and `Done` is pinned to its bottom so it stays visible at 1180×820.
- DOM hooks: `.theme-option[data-mode="sun|light|dark|schedule|system"]` (aria-pressed), `#settings-schedule` (hidden unless schedule), `.schedule-step[data-field="darkFrom|darkTo"][data-step="-30|30"]`, `#settings-dark-from`, `#settings-dark-to`, `.night-option[data-night="off|on"]`, `#settings-theme-status`.

## Agents and order
1. **Main session:** save this plan as `docs/phases/PHASE-4.md`.
2. **In parallel** (the contracts above are fixed):
   - **`bart-backend`:** theme in `validateSettings` (optional, defaults filled in, strict sub-keys), `lat`/`lon` in the departures station, tests. `npm test` must pass.
   - **`board-ui`:** first `sun.js`, `theme.js`, the `settings.js` schema, and their unit tests. Then tokens and CSS, `theme-boot.js`, `board.js` wiring, and the panel Theme section. Smoke-check with `npm run mock`.
3. **`qa-playwright`** (after both): update `helpers.js`, write `theme.spec.js`, run `npm run test:ui`, then the `ipad-check` MCP pass: 1180 and 1366 × light / dark / night, board and sheet (screenshots `screenshots/phase4-*.png`).
4. **Fix loop:** issues go back to the owning agent, then QA re-checks.
5. **Main session:** `npm test`, `npm run test:ui`, `/code-review`, close out.

## Test plan → acceptance checks

| Acceptance check | How it's proven |
|------------------|-----------------|
| Sunrise/sunset maths | `sun.test.js`: Embarcadero on 2026-06-21 (sunrise ≈ 5:48 AM PDT, sunset ≈ 8:35 PM PDT) and 2026-12-21 (≈ 7:20 AM / 4:54 PM PST), within ±3 min. Both DST change days (2026-03-08, 2026-11-01) give a sunrise before the sunset on the same Pacific date. Antioch and Millbrae differ from EMBR by < 5 min. A polar latitude (78° N in June) → `polar: 'day'`. |
| Mode logic | `theme.test.js`: each mode; schedule crossing midnight and not crossing it, at the exact boundaries (`from` is dark, `to` is light); `nextChange` for sun and schedule; night window on/off and only when dark; laMinutes/laDate across DST and when the UTC date differs from the Pacific date. |
| Schema and migration | Client and server: a 4-key copy reads back with `DEFAULT_THEME`; each bad theme field → invalid (bad mode, `"19:15"`, `"24:00"`, equal from/to, missing or unknown sub-key, non-boolean nightDim); `?theme=` parsing. |
| Each mode works | `theme.spec.js`: Light and Dark via the sheet → `html[data-theme]` matches and the body background is white / black. System + `emulateMedia({ colorScheme })` light → dark flips within 1 s without a reload. Schedule 19:00–07:00 with a fake clock at 18:59 → light, `runFor(60 s)` → dark; 06:59 → dark, then light at 07:00. Steppers: `+` on From → 7:30 PM, saved in the PUT body. |
| Sunset and sunrise, winter and summer | The spec imports `sunTimes` from `public/sun.js` to get EMBR's exact times, installs the clock 1 min before each boundary on 2026-12-21 and 2026-06-21, and checks the theme before, then flipped after `runFor(2 min)`. Both directions (sunset → dark, sunrise → light). |
| Smooth, no flash | `data-theme-fading` appears on a change and is gone after ~700 ms. On load with a saved light theme, the first screenshot/computed background is already white (boot script); there's no fade on first load. |
| Night palette | Off by default (no `data-night` at 23:30 with dark). On → `data-night` at 23:30, gone at 05:00 and in the light theme. |
| Contrast | Specs compute WCAG ratios from computed styles: `--text`, `--text-muted`, `--text-dim`, `--warn`, `--error` and sheet control text against their backgrounds ≥ 4.5:1 in dark, light and night; the light bar outline ≥ 3:1 against white. |
| Screenshots | `ipad-check` pass: 1180×820 and 1366×1024 × light / dark / night, board and open sheet. No overflow, the Done button visible, the yellow bar visible on white. |
| Persistence | Choose Light, reload → light, from both localStorage and the stubbed server copy. |
| No clutter | With the sheet closed, the board's DOM has no new visible elements (the Phase 2 "no controls" spec still passes). |
| Nothing else broke | `npm test`, `npm run test:ui` (Phase 2/3 specs green). |
| Review | `/code-review` on the phase diff. |

## Risks and open questions
1. **Existing UI specs become time-dependent.** The default `sun` mode makes the theme depend on when the tests run. Phase 2/3 specs don't assert colors, but QA will check that, and any spec that does depend on the theme sets `?theme=` or a fake clock. QA also runs the full suite once with a night clock to confirm.
2. **The left column gets taller.** Theme adds about 4 rows. It scrolls, and Done is pinned. QA checks at 1180×820 that nothing important is off-screen when the sheet opens. If it's cramped, the night toggle moves next to the theme buttons (I'll check with you if the layout needs a bigger change).
3. **The iPad clock** drives theme timing, unlike data age, which uses `serverTime`. A clock that's a few minutes off only shifts the switch by that much. Acceptable.
4. **WebKit in Playwright vs real Safari** for the fade and the boot script: covered by the real-iPad check in Phase 5.
5. Still pending (your step): `npm test` on the Windows desktop.

## Close-out
Add an Outcome section here, tick the Phase 4 boxes in `docs/PLAN.md`, add decisions to `docs/DECISIONS.md` (theme schema and optional-key migration, Pacific time for theme maths, coords from the departures payload with the EMBR fallback, night window 23:00–05:00 off by default, 30-min schedule steps, boot script for no flash), update `CLAUDE.md` if the layout changes, and commit.

## Outcome

Built by `board-ui` (front end) and by the main session (backend; the `bart-backend` agent launch was blocked by a permission check, and the change was small). Verified by `qa-playwright` in WebKit at 1180×820 and 1366×1024, plus a Chromium MCP pass in light, dark and night.

**Verified:** `npm test` 120/120. `npm run test:ui` 209 passed, 1 skipped (the real-server-store spec runs in one project only). `tests/ui/theme.spec.js` has 40 tests per project covering every acceptance row. The Phase 2/3 specs are also green with a 12 h clock shift, so the suite doesn't depend on the time of day. Screenshots: `screenshots/phase4-*.png` (git-ignored). `/code-review`: no blocking findings.

**Sun times (EMBR):** 2026-06-21 5:47:56 AM / 8:35:01 PM PDT; 2026-12-21 7:21:27 AM / 4:54:12 PM PST. In the specs the theme flips within 2 s of each boundary.

**Contrast (WCAG, on --bg):** text 19.1 / 19.5 / 8.3 (dark / light / night); muted 8.2 / 7.9 / 6.3; dim 5.0 / 6.3 / 4.9; warn 11.5 / 6.2 / 6.7; error 6.9 / 5.9 / 5.5. Light bar outline (#4a525c, 1.5 px) 7.9:1 against white.

**What changed from the plan:**
1. The URL override is held as `themeMode` inside the overrides object, so it isn't confused with the `theme` settings object. The URL is still `?theme=`.
2. Sheet layout: Done is pinned below a `.sheet-scroll` wrapper. After QA found the night toggle below the fold in Schedule mode at 1180×820, "Times per row" and "Dim late at night" each sit on one row with their buttons and the spacing is tighter. The whole column now fits without scrolling (703/703 px).
3. `theme-boot.js` also stores `until` (the next change). If that time has passed, it paints the opposite theme; after 12 h it applies nothing. This came from code review: a morning reload no longer flashes the night's dark theme.
4. `nextChange` (the status line) covers light/dark flips only, not the edges of the night window. If a schedule time falls in the hour skipped at spring-forward, the status line can be up to 30 min late; the switch itself is still on time.
5. The client theme and settings validators now share the server's `isPlainObject` rule. A parity test runs 40 themes through both validators.
6. `?theme=` and a panel tap follow the Phase 3 rule: the tap saves what's shown (including the URL's mode) plus the change.

**Fixed along the way (from before Phase 4):** QA found that the departures timeout (`AbortSignal.any` + `AbortSignal.timeout`) could be lost under load in WebKit. Polling then stopped for good and Offline never showed (14 of 50 stress runs, and 20 of 50 on Phase 3 HEAD). All request timeouts now use a plain `setTimeout` that aborts the request's own controller. The stress run now passes 50/50.

**Review findings accepted, not changed:**
- After a station switch, the previous station's coordinates are used until the first payload (about a minute's difference in sun times).
- The theme is resolved on the 1 s tick (cheap).
- A failed station list means the Embarcadero fallback coordinates are used.

**Notes and follow-ups:**
- Real Safari behaviour of the fade, the boot script and the sheet scrollbar is part of the Phase 5 real-iPad check.
- A theme changed on another device shows up on the next page load (as for other settings).

**Still open (user):** `npm test` on the Windows desktop.
