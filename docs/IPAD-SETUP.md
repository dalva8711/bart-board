# iPad setup (kiosk run-book)

How to set up the iPad Air (iOS 27, landscape) as an always-on board. Do this once the server is
running on the Windows desktop (Phase 7), or on the Mac with `HOST=0.0.0.0` in `.env` for a test run.

## 1. Open the board
1. Put the iPad on the same Wi-Fi as the server.
2. In Safari, open `http://<server-ip>:8080` (the computer's LAN address, e.g. `192.168.1.20`).
3. Check that departures show up.

## 2. Add to Home Screen (full screen, no Safari bars)
1. Tap **Share**, then **Add to Home Screen**. The name is pre-filled as **BART**. Tap **Add**.
2. From now on, open the board from the **BART** icon, not from Safari. It opens full screen with no address bar.
3. The Home Screen app always opens plain `/` (URL overrides like `?station=` are dropped) and has its own storage, separate from Safari. It gets the station from the server's saved settings. If the station looks wrong, set it once with the settings long-press inside the app.

## 3. Keep the screen on
- **Settings → Display & Brightness → Auto-Lock → Never.**
- Keep the iPad **plugged in**. Optional: **Settings → Battery → Optimized Battery Charging** on, to limit battery wear from being charged all the time.
- Set the brightness to a comfortable level and turn off **Auto-Brightness** if the board gets too dim at night (**Settings → Accessibility → Display & Text Size**).
- The page also asks for a Screen Wake Lock. That's a backup only; the Auto-Lock setting is what really keeps the screen on.

## 4. Guided Access (locks the iPad to the board)
1. **Settings → Accessibility → Guided Access → On.**
2. **Passcode Settings → Set Guided Access Passcode** (and Face ID / Touch ID if you like).
3. **Time Limits → off**, and **Display Auto-Lock → Never** (inside Guided Access settings).
4. Open the **BART** Home Screen app and **triple-click** the top (or Home) button → **Guided Access**.
5. Options: **Touch on** (needed for the settings long-press), **Sleep/Wake button off**, **Volume buttons off**, **Motion off** (the board is landscape only).
6. Tap **Start**.

To leave Guided Access: triple-click and enter the passcode.

## 5. Using the board
- **Settings:** press and hold anywhere on the screen for 1.5 s.
- The board recovers by itself: if the server restarts, it retries (2 s, 4 s, 8 s … up to every 60 s) and shows a red footer until it's back.
- It reloads itself at **03:30** every night, and within about 5 minutes of a deploy (a new version on the server). It reloads only when the server is reachable, so it never lands on a "cannot connect" page.
- The layout moves by a pixel or two every few minutes, to prevent burn-in. That's intentional.

## Real-iPad check (Phase 5 sign-off)
Leave it running for a few hours (ideally overnight) and confirm:
- [ ] Opens full screen from the Home Screen icon. The icon looks right.
- [ ] Pinch, double-tap, pull-down and text selection do nothing. The long-press opens settings.
- [ ] The screen stays on for hours in Guided Access.
- [ ] Stop the server for a minute: the red "Offline" footer appears, the last data stays, and it recovers by itself after a restart.
- [ ] Change a CSS file on the server and restart it: the iPad shows the change within about 5 minutes without being touched.
- [ ] It's still running the next morning (after the 03:30 reload).

Write any issues in `docs/DECISIONS.md`.
