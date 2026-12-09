import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { createClient } from './bart-client.js';

/** Live BART source. Interface: { etd(abbr), stations(), bsa(), elev() } returning raw BART JSON. */
export function liveSource({ apiKey, fetch, timeoutMs, retryDelayMs } = {}) {
  const client = createClient({ apiKey, fetch, timeoutMs, retryDelayMs });
  return {
    etd: (abbr) => client.fetchEtd(abbr),
    stations: () => client.fetchStations(),
    bsa: () => client.fetchAdvisories(),
    elev: () => client.fetchElevators(),
  };
}

/** Fixture-backed source: never touches the network. */
export function mockSource(fixturesDir) {
  const read = async (name) => JSON.parse(await readFile(path.join(fixturesDir, name), 'utf8'));
  return {
    stations: () => read('stations.json'),
    bsa: () => read('bsa.json'),
    elev: () => read('elev.json'),
    async etd(abbr) {
      // abbr is validated by the caller; re-check so a path can never be built from raw input.
      if (!/^[A-Z0-9]{4}$/.test(abbr)) throw new Error('invalid abbr');
      try {
        return await read(`etd-${abbr.toLowerCase()}.json`);
      } catch (err) {
        if (err.code !== 'ENOENT') throw err;
        return read('etd-empty.json');
      }
    },
  };
}
