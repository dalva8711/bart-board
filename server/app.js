import express from 'express';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));

/**
 * Builds the Express app. Kept separate from index.js so tests can start it on a random port.
 * @param {{ mock?: boolean }} options
 */
export function createApp({ mock = false } = {}) {
  const app = express();
  app.disable('x-powered-by');

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, version, mock, time: new Date().toISOString() });
  });

  // Phase 1 adds /api/stations and /api/departures/:abbr here.

  app.use(express.static(path.join(rootDir, 'public')));
  return app;
}
