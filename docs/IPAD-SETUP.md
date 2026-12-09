# iPad setup (kiosk run-book)

How to set up the iPad Air (iOS 27, landscape) as an always-on board. Do this once the board is
deployed to Vercel (Phase 7). For a test run before that, use the Mac with `HOST=0.0.0.0` in `.env`
and open `http://<mac-ip>:8080` from the same Wi-Fi.

## 1. Open the board
1. Connect the iPad to any Wi-Fi with internet access.
2. In Safari, open the board's Vercel address, `https://<project>.vercel.app` (or your custom domain).
3. Check that departures show up.

## 2. Add to Home Screen (full screen, no Safari bars)
1. Tap **Share**, then **Add to Home Screen**. The name is pre-filled as **BART**. Tap **Add**.
2. From now on, open the board from the **BART** icon, not from Safari. It opens full screen with no address bar.
3. The Home Screen app always opens plain `/` (URL overrides like `?station=` are dropped) and has its own storage, separate from Safari. Settings are saved **only on the device**, so a fresh Home Screen app starts on Embarcadero. **Set the station once with the settings long-press inside the app** (not in Safari). If Safari's website data is ever cleared, do it again.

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
- The board recovers by itself: if the board's server can't be reached (Wi-Fi down, Vercel hiccup), it retries (2 s, 4 s, 8 s … up to every 60 s) and shows a red footer until it's back.
- It reloads itself at **03:30** every night, and within about 5 minutes of a deploy (every Vercel deploy is a new version). It reloads only when the server is reachable, so it never lands on a "cannot connect" page.
- The layout moves by a pixel or two every few minutes, to prevent burn-in. That's intentional.

## Real-iPad check (Phase 5 sign-off, done in Phase 7 against the Vercel URL)
Leave it running for a few hours (ideally overnight) and confirm:
- [ ] Opens full screen from the Home Screen icon. The icon looks right.
- [ ] Pinch, double-tap, pull-down and text selection do nothing. The long-press opens settings.
- [ ] The screen stays on for hours in Guided Access.
- [ ] Turn the iPad's Wi-Fi off for a minute (from Control Center before starting Guided Access, or turn the router off): the red "Offline" footer appears, the last data stays, and it recovers by itself when Wi-Fi is back.
- [ ] Push a small CSS change to `main` and wait for the Vercel deploy: the iPad shows the change within about 5 minutes without being touched.
- [ ] It's still running the next morning (after the 03:30 reload).

Write any issues in `docs/DECISIONS.md`.
