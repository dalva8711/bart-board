import express from 'express';
import path from 'node:path';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createCache } from './cache.js';
import { normalizeAdvisories, normalizeElevators, normalizeEtd, normalizeStations } from './normalize.js';
import { liveSource, mockSource } from './sources.js';
// Static JSON imports (not readFileSync + computed paths) so Vercel's bundler always includes them.
import pkg from '../package.json' with { type: 'json' };
import stationsSnapshot from './data/stations.json' with { type: 'json' };

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = pkg;
const defaultPublicDir = path.join(rootDir, 'public');
const defaultFixturesDir = path.join(rootDir, 'tests', 'fixtures');

const ETD_TTL_MS = 20_000;
const STATIONS_TTL_MS = 24 * 60 * 60 * 1000;
const STATIONS_RETRY_MS = 60_000;
const ADVISORIES_TTL_MS = 60_000;
const ELEVATORS_TTL_MS = 5 * 60 * 1000;
const EXTRAS_RETRY_MS = 60_000;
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

/** Build id on Vercel: the first 12 hex chars of sha256(deployment id), new on every deploy. */
export function deploymentBuild(id) {
  return createHash('sha256').update(String(id)).digest('hex').slice(0, 12);
}

/**
 * Builds the Express app without listening. server/index.js listens locally; the root index.js
 * default-exports it for Vercel. Tests start it on a random port.
 * @param {{
 *   mock?: boolean,
 *   source?: { etd(abbr: string): Promise<object>, stations(): Promise<object>, bsa?(): Promise<object>, elev?(): Promise<object> },
 *   apiKey?: string,
 *   now?: () => number,
 *   fixturesDir?: string,
 *   publicDir?: string,
 *   deploymentId?: string,
 * }} options  `source`, `now` and `deploymentId` exist so tests can inject fakes. When
 *   `deploymentId` (default `VERCEL_DEPLOYMENT_ID`, else `VERCEL_GIT_COMMIT_SHA`) is set, the health `build` comes from
 *   it, because public/ is not readable inside a Vercel function; otherwise from hashing `publicDir`.
 *   A `source` without `bsa`/`elev` makes /api/advisories and /api/elevators answer 502.
 */
export function createApp({
  mock = false,
  source,
  apiKey,
  now = Date.now,
  fixturesDir = defaultFixturesDir,
  publicDir = defaultPublicDir,
  // The commit SHA is a fallback so a deploy still changes `build` if the deployment id is ever missing.
  deploymentId = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA,
} = {}) {
  const build = deploymentId ? deploymentBuild(deploymentId) : computeBuild(publicDir);
  const upstream = source ?? (mock ? mockSource(fixturesDir) : liveSource({ apiKey }));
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
  const advisoriesCache = createCache({ ttlMs: ADVISORIES_TTL_MS, failureTtlMs: EXTRAS_RETRY_MS, now });
  const elevatorsCache = createCache({ ttlMs: ELEVATORS_TTL_MS, failureTtlMs: EXTRAS_RETRY_MS, now });

  /** Never throws: live list, else last good, else the bundled snapshot (updatedAt null). */
  async function getStations() {
    try {
      const r = await stationsCache.get('stations', () => tracked(async () => normalizeStations(await upstream.stations())));
      return { stations: r.value, updatedAt: new Date(r.fetchedAt).toISOString() };
    } catch {
      // normalizeStations builds new objects, so callers never share or mutate the imported snapshot.
      return { stations: normalizeStations(stationsSnapshot), updatedAt: null };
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

  // Phase 6 extras: one shared upstream call per TTL for every board, last good copy (stale) on failure.
  // Not wrapped in tracked(): /api/health's `upstream` is about the departures/stations feeds only.
  app.get('/api/advisories', async (req, res) => {
    if (typeof upstream.bsa !== 'function') return res.status(502).json({ error: 'upstream_unavailable' });
    let result;
    try {
      result = await advisoriesCache.get('bsa', async () => normalizeAdvisories(await upstream.bsa()));
    } catch {
      return res.status(502).json({ error: 'upstream_unavailable' });
    }
    res.json({
      advisories: result.value,
      updatedAt: new Date(result.fetchedAt).toISOString(),
      serverTime: new Date(now()).toISOString(),
      stale: result.stale,
    });
  });

  app.get('/api/elevators', async (req, res) => {
    if (typeof upstream.elev !== 'function') return res.status(502).json({ error: 'upstream_unavailable' });
    let result;
    try {
      result = await elevatorsCache.get('elev', async () => {
        const raw = await upstream.elev();
        return normalizeElevators(raw, (await getStations()).stations);
      });
    } catch {
      return res.status(502).json({ error: 'upstream_unavailable' });
    }
    res.json({
      outages: result.value,
      updatedAt: new Date(result.fetchedAt).toISOString(),
      serverTime: new Date(now()).toISOString(),
      stale: result.stale,
    });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'not_found' });
  });

  // no-cache: Safari always revalidates (ETag) so a reload picks up a deploy, module imports included.
  app.use(express.static(publicDir, { setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));

  // Express 5 forwards rejected async handlers here. Log only the error name, never details.
  // No route parses a request body (the API is read-only since the Vercel prep).
  app.use((err, req, res, next) => {
    console.error(`request failed: ${err?.name ?? 'Error'}`);
    if (res.headersSent) return next(err);
    const status = err?.status ?? err?.statusCode;
    if (Number.isInteger(status) && status >= 400 && status < 500) {
      // Keep the real 4xx status but a generic body.
      return res.status(status).json({ error: 'bad_request' });
    }
    res.status(500).json({ error: 'internal' });
  });

  return app;
}
