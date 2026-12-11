# BART Board

A live BART departure board for a wall-mounted iPad. It shows real-time train departures for one
station, full screen, with no buttons or menus in the way.

**Live:** https://platformboard.vercel.app/

The board runs as a web page. It's built for an iPad Air in landscape, locked in Guided Access, but
any modern browser can open it.

---

## What it does

### The board
- **Header:** the station name and the current time.
- **Departures:** grouped by platform and direction. Each row shows the line color, the destination,
  the next 2 or 3 departures (`Leaving`, `3 min`, `11 min`) and the number of cars.
- **Footer:** a quiet "Updated 12 s ago". It turns amber when the data is getting old and red when
  the board is offline.
- **Late at night** it shows "No scheduled departures" instead of an empty screen.
- The board refreshes about every 15 seconds. It only shows what BART returned: minutes are never
  counted down or guessed between updates. Old data is dimmed after 3 minutes and replaced with "No
  live data" after 10.

### Delays and service alerts
- **Delays** of 2 minutes or more show in amber with a small `+N`.
- **Cancelled trains** are struck through and dimmed.
- **Service advisories** from BART show in a slim banner under the header, only when there's an
  active advisory for the whole system or for your station. Several advisories take turns every 15 s.
  The banner hides itself when there's nothing to report.

### Themes
- **Auto (sunrise/sunset)** is the default: the board goes dark at sunset and light at sunrise,
  worked out from the selected station's location.
- You can also choose **Light**, **Dark**, **Auto (schedule)** (for example, dark from 19:00 to 07:00)
  or **Follow system**.
- An optional **night dim** uses a softer palette from 23:00 to 05:00 in dark mode.

### Optional extras (off by default)
- **Elevator outages:** a small line when BART lists an elevator out of service at your station.
- **Bike icon:** a tiny icon on rows whose next train allows bikes.
- **Walk time:** set how many minutes it takes you to walk to the platform. A row shows **"Leave
  now"** when a train is that many minutes away (or one more). Times are never changed and no train
  is hidden.

### Built for an always-on screen
- Prevents accidental zoom, text selection and pull-to-refresh.
- Keeps the screen awake (Screen Wake Lock) where the browser allows it.
- If the connection drops, it keeps showing the last data with an offline notice and retries on its
  own (2 s, 4 s, 8 s … up to every 60 s).
- Reloads itself at 03:30 every night, and within about 5 minutes of a new deploy, so updates reach
  the iPad without touching it.
- Shifts the layout by a pixel or two every few minutes to prevent burn-in.

---

## How to use it

### Open the board
Go to **https://platformboard.vercel.app/**. It opens on Embarcadero (EMBR) until you pick a station.
Use landscape: in portrait the board asks you to rotate the device.

### Open settings
There are no visible buttons. **Press and hold anywhere on the screen for about 1.5 seconds** to open
the settings sheet. From there you can:

- **Search for and pick a station.**
- **Filter** to one platform or one direction (North / South).
- Choose **2 or 3 departures** per destination.
- Choose a **theme** (and the dark hours for the schedule mode, or night dim).
- Turn on the **extras**: advisories, elevator outages, bike icon, walk time.

Changes apply and save as soon as you tap them. Tap **Done** to close the sheet. It also closes by
itself after 60 seconds without a touch, so the board never gets stuck on settings.

Settings are stored **on the device** (in the browser's `localStorage`). Each device keeps its own,
and there are no accounts.

### Link to a specific board
URL parameters override the saved settings for that visit (handy for bookmarks and testing):

| Parameter | Values | Example |
|-----------|--------|---------|
| `station` | A BART station abbreviation | `?station=MONT` |
| `platform` | `1`–`9` | `?platform=2` |
| `dir` | `north`, `south` | `?dir=south` |
| `times` | `2`, `3` | `?times=2` |
| `theme` | `sun`, `light`, `dark`, `schedule`, `system` | `?theme=dark` |

Example: https://platformboard.vercel.app/?station=MONT&dir=south&theme=dark

### Set up an iPad as a wall board
In short:

1. Open the board in Safari, tap **Share → Add to Home Screen**, and from then on open it from the
   **BART** icon (full screen, no Safari bars).
2. Set the station with the long-press **inside the Home Screen app** (it has its own storage, separate
   from Safari).
3. Set **Auto-Lock → Never** and keep the iPad plugged in.
4. Turn on **Guided Access** with **Touch on** (needed for the long-press), then start it from the
   board.

The full step-by-step guide is in [`docs/IPAD-SETUP.md`](docs/IPAD-SETUP.md).

---

## Running it yourself

Needs **Node.js 26**.

```sh
npm install
cp .env.example .env    # then put your BART API key in .env
npm run dev             # http://127.0.0.1:8080, live BART data
```

Get a free BART API key at https://www.bart.gov/schedules/developers. The key stays on the server and
is never sent to the browser.

| Command | What it does |
|---------|--------------|
| `npm run dev` | Local server with auto-restart, live BART data |
| `npm run mock` | Same, but serves saved BART responses from `tests/fixtures/` (works offline) |
| `npm start` | Local server without auto-restart |
| `npm test` | Server and front-end unit tests (`node --test`) |
| `npm run test:ui` | Playwright tests in WebKit at both iPad Air sizes |
| `npm run check:deploy -- <url>` | Checks a deployed board: page, headers, live data, and that the API key leaks nowhere |

To try it from an iPad on the same Wi-Fi, set `HOST=0.0.0.0` in `.env` and open `http://<your-mac-ip>:8080`.

### API
The server is a small read-only proxy in front of the BART API. It caches responses, cleans up BART's
data, and serves the last good data (marked `stale`) if BART has a hiccup.

| Endpoint | Returns |
|----------|---------|
| `GET /api/departures/:abbr` | Departures for a station, grouped by platform |
| `GET /api/stations` | All BART stations (abbreviation, name, location) |
| `GET /api/advisories` | Active service advisories |
| `GET /api/elevators` | Elevator outages |
| `GET /api/health` | Server status and build id |

### Deploying
The live board is hosted on **Vercel** and deploys from the `main` branch on GitHub. The root
`index.js` exports the Express app, `public/` is served by Vercel's CDN, and the only setting needed is
the `BART_API_KEY` environment variable. See [`docs/phases/PHASE-7.md`](docs/phases/PHASE-7.md) for the
run-book and troubleshooting.

---

## Project layout

```
index.js       Vercel entry (exports the Express app)
server/        Express app and BART client
public/        The board page (vanilla HTML, CSS and JS, no build step)
scripts/       Dev tools (deploy checks)
tests/         Unit tests, Playwright UI tests and saved BART responses
docs/          Plan, decisions, phase notes and the iPad setup guide
```

Data comes from the [BART API](https://www.bart.gov/schedules/developers). This project isn't
affiliated with BART.
