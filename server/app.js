import express from 'express';
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCache } from './cache.js';
import { normalizeEtd, normalizeStations } from './normalize.js';
import { liveSource, mockSource } from './sources.js';
import { validateSettings } from './settings.js';
import { createMemoryStore, createSettingsStore } from './settings-store.js';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const defaultPublicDir = path.join(rootDir, 'public');
const defaultFixturesDir = path.join(rootDir, 'tests', 'fixtures');
const snapshotPath = path.join(rootDir, 'server', 'data', 'stations.json');
const defaultSettingsFile = path.join(rootDir, 'data', 'settings.json');

const ETD_TTL_MS = 20_000;
const STATIONS_TTL_MS = 24 * 60 * 60 * 1000;
const STATIONS_RETRY_MS = 60_000;
const ABBR_RE = /^[A-Za-z0-9]{4}$/;

/**
 * Build id for /api/health (Phase 5): the first 12 hex chars of a sha256 over every file under
 * `dir` (sorted, '/'-separated relative paths + bytes), so it is the same on Windows and macOS.
 * Any deployed change to public/ changes it, and the board reloads itself.
 */
const JUNK_RE = /^(thumbs\.db|desktop\.ini)$|~$|\.(swp|swo|tmp|bak)$/i;

export function computeBuild(dir) {
  let files;
  try {
    files = readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.relative(dir, path.join(d.parentPath, d.name)).split(path.sep).join('/'))
      // Dotfiles are never served; OS junk (Thumbs.db, desktop.ini, editor backups) must not fake a deploy.
      .filter((rel) => !rel.split('/').some((part) => part.startsWith('.') || JUNK_RE.test(part)))
      .sort();
  } catch {
    return 'unknown'; // unreadable public dir: express.static reports it per request instead
  }
  const hash = createHash('sha256');
  for (const rel of files) {
    hash.update(rel).update('\0');
    hash.update(readFileSync(path.join(dir, ...rel.split('/')))).update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

/**
 * Builds the Express app. Kept separate from index.js so tests can start it on a random port.
 * @param {{
 *   mock?: boolean,
 *   source?: { etd(abbr: string): Promise<object>, stations(): Promise<object> },
 *   apiKey?: string,
 *   now?: () => number,
 *   fixturesDir?: string,
 *   settingsStore?: { read(): Promise<object>, write(settings: object): Promise<object> },
 *   settingsFile?: string,
 *   publicDir?: string,
 * }} options  `source` and `now` exist so tests can inject fakes. Without `settingsStore`, mock mode
 *   keeps settings in memory and live mode uses the file store at `settingsFile` (default data/settings.json).
 */
export function createApp({
  mock = false,
  source,
  apiKey,
  now = Date.now,
  fixturesDir = defaultFixturesDir,
  settingsStore,
  settingsFile = defaultSettingsFile,
  publicDir = defaultPublicDir,
} = {}) {
  const build = computeBuild(publicDir);
  const upstream = source ?? (mock ? mockSource(fixturesDir) : liveSource({ apiKey }));
  const store = settingsStore ?? (mock ? createMemoryStore({ now }) : createSettingsStore({ file: settingsFile, now }));
  const health = { lastSuccessAt: null, lastErrorAt: null, lastError: null };

  // Records upstream outcome for /api/health. Only short codes are kept, never messages or URLs.
  async function tracked(fn) {
    try {
      const out = await fn();
      health.lastSuccessAt = new Date(now()).toISOString();
      return out;
    } catch (err) {
      health.lastErrorAt = new Date(now()).toISOString();
      health.lastError = typeof err?.code === 'string' && /^[a-z0-9_]{1,30}$/.test(err.code) ? err.code : 'error';
      throw err;
    }
  }

  const stationsCache = createCache({ ttlMs: STATIONS_TTL_MS, failureTtlMs: STATIONS_RETRY_MS, now });
  const etdCache = createCache({ ttlMs: ETD_TTL_MS, now });

  /** Never throws: live list, else last good, else the bundled snapshot (updatedAt null). */
  async function getStations() {
    try {
      const r = await stationsCache.get('stations', () => tracked(async () => normalizeStations(await upstream.stations())));
      return { stations: r.value, updatedAt: new Date(r.fetchedAt).toISOString() };
    } catch {
      const snapshot = JSON.parse(readFileSync(snapshotPath, 'utf8'));
      return { stations: normalizeStations(snapshot), updatedAt: null };
    }
  }

  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, version, build, mock, time: new Date(now()).toISOString(), upstream: { ...health } });
  });

  app.get('/api/stations', async (req, res) => {
    res.json(await getStations());
  });

  app.get('/api/departures/:abbr', async (req, res) => {
    const abbr = String(req.params.abbr).toUpperCase();
    const { stations } = await getStations();
    const station = ABBR_RE.test(abbr) ? stations.find((s) => s.abbr === abbr) : undefined;
    if (!station) return res.status(404).json({ error: 'unknown_station' });

    let result;
    try {
      result = await etdCache.get(abbr, () => tracked(async () => normalizeEtd(await upstream.etd(abbr), station)));
    } catch {
      return res.status(502).json({ error: 'upstream_unavailable' });
    }
    // lat/lon let the board work out sunrise and sunset for the Auto theme (Phase 4).
    const coords = Number.isFinite(station.lat) && Number.isFinite(station.lon) ? { lat: station.lat, lon: station.lon } : {};
    res.json({
      station: { abbr: station.abbr, name: station.name, ...coords },
      updatedAt: new Date(result.fetchedAt).toISOString(),
      serverTime: new Date(now()).toISOString(),
      stale: result.stale,
      platforms: result.value.platforms,
    });
  });

  async function stationAbbrs() {
    const { stations } = await getStations();
    return new Set(stations.map((s) => s.abbr));
  }

  app.get('/api/settings', async (req, res) => {
    const { settings, savedAt } = await store.read();
    // A stored copy that no longer validates (hand-edited, station removed) is treated as absent.
    const checked = settings === null ? { ok: false } : validateSettings(settings, await stationAbbrs());
    if (!checked.ok) return res.json({ settings: null, savedAt: null });
    res.json({ settings: checked.settings, savedAt });
  });

  app.put('/api/settings', express.json({ limit: '2kb' }), async (req, res) => {
    const checked = validateSettings(req.body, await stationAbbrs());
    if (!checked.ok) return res.status(400).json({ error: 'invalid_settings' });
    const { settings, savedAt } = await store.write(checked.settings);
    res.json({ settings, savedAt });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // no-cache: Safari always revalidates (ETag) so a reload picks up a deploy, module imports included.
  app.use(express.static(publicDir, { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

  // Express 5 forwards rejected async handlers here. Log only the error name, never details
  // (body-parser errors carry the raw body, so it must never be logged).
  app.use((err, req, res, next) => {
    console.error(`request failed: ${err?.name ?? 'Error'}`);
    if (res.headersSent) return next(err);
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_request' });
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
    const status = err?.status ?? err?.statusCode;
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      // Keep the real 4xx status (e.g. 415 charset.unsupported) but a generic body.
      if (status === 413) return res.status(413).json({ error: 'too_large' });
      return res.status(status).json({ error: status === 415 ? 'unsupported' : 'bad_request' });
    }
    res.status(500).json({ error: 'internal' });
  });

  return app;
}
