/**
 * Deploy check (Phase 7): runs the production checks from docs/PLAN.md against any base URL.
 *
 *   npm run check:deploy -- https://<project>.vercel.app
 *
 * The key-leak check uses BART_API_KEY from the shell or .env (loaded by --env-file-if-exists).
 * The key itself is never printed. Exit code 0 when nothing failed (warnings allowed), else 1.
 * No dependencies: Node's built-in fetch only.
 */

const TIMEOUT_MS = 15_000;
const BUILD_RE = /^[0-9a-f]{12}$/;
// Stable marker of public/index.html (the board page), not some Vercel placeholder.
const PAGE_MARKER = '<title>BART Board</title>';

/** Returns origin + path without query, hash or trailing slashes; throws for a non-http(s) / invalid URL. */
export function normalizeBaseUrl(baseUrl) {
  let url;
  try {
    url = new URL(String(baseUrl));
  } catch {
    throw new TypeError('base URL is not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError('base URL must start with http:// or https://');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

/**
 * @param {string} baseUrl  e.g. https://bart-board.vercel.app (a trailing slash is fine)
 * @param {{ key?: string, fetch?: typeof globalThis.fetch, timeoutMs?: number }} [options]
 * @returns {Promise<{ ok: boolean, results: { name: string, status: 'pass'|'warn'|'fail', detail: string }[], build: string|null, keyChecked: boolean }>}
 */
export async function runChecks(baseUrl, { key, fetch = globalThis.fetch, timeoutMs = TIMEOUT_MS } = {}) {
  const base = normalizeBaseUrl(baseUrl);
  const results = [];
  const seen = []; // { path, text } for every body and header value, for the key-leak check
  let build = null;

  const add = (name, status, detail) => results.push({ name, status, detail });

  // redirect 'manual': every response we actually get is scanned (a 3xx's Location included) and
  // a redirect simply fails that check's status expectation.
  /** GET a path. Never throws: a network error / timeout comes back as { error }. */
  async function get(path) {
    try {
      const res = await fetch(base + path, { signal: AbortSignal.timeout(timeoutMs), redirect: 'manual' });
      const text = await res.text();
      seen.push({ path, text });
      for (const [name, value] of res.headers) seen.push({ path, text: `${name}: ${value}` });
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { res, text, json };
    } catch (err) {
      const reason = err?.name === 'TimeoutError' ? `timed out after ${Math.round(timeoutMs / 1000)} s` : `network error (${err?.cause?.code ?? err?.cause?.message ?? err?.message ?? 'unknown'})`;
      return { error: reason };
    }
  }

  /** Runs one check; `fn` returns [status, detail] or throws a string/Error for fail. */
  async function check(name, path, fn) {
    const r = await get(path);
    if (r.error) return add(name, 'fail', r.error);
    try {
      const [status, detail] = fn(r);
      add(name, status, detail);
    } catch (err) {
      add(name, 'fail', err instanceof Error ? err.message : String(err));
    }
  }

  const expectStatus = (res, want) => {
    if (res.status !== want) throw new Error(`HTTP ${res.status}, expected ${want}`);
  };
  const expectJson = (json) => {
    if (json === null || typeof json !== 'object') throw new Error('response is not JSON');
  };

  await check('board page', '/', ({ res, text }) => {
    expectStatus(res, 200);
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('text/html')) throw new Error(`content-type is "${type}", expected text/html`);
    if (!text.includes(PAGE_MARKER)) throw new Error('page does not look like the board (title missing)');
    return ['pass', '200 text/html, board page'];
  });

  await check('static cache header', '/styles.css', ({ res }) => {
    expectStatus(res, 200);
    const cc = res.headers.get('cache-control') ?? '';
    if (!/\bno-cache\b/i.test(cc)) throw new Error(`Cache-Control is "${cc}", expected no-cache`);
    return ['pass', `200, Cache-Control: ${cc}`];
  });

  await check('health', '/api/health', ({ res, json }) => {
    expectStatus(res, 200);
    expectJson(json);
    // Record the build first so it is printed even when another health field fails.
    if (typeof json.build === 'string' && BUILD_RE.test(json.build)) build = json.build;
    if (json.ok !== true) throw new Error('ok is not true');
    if (json.mock !== false) throw new Error(`mock is ${JSON.stringify(json.mock)}, expected false (server is serving fixtures)`);
    if (build === null) throw new Error(`build ${JSON.stringify(json.build)} is not 12 hex characters`);
    return ['pass', `ok, live, build ${build}`];
  });

  await check('stations', '/api/stations', ({ res, json }) => {
    expectStatus(res, 200);
    expectJson(json);
    if (!Array.isArray(json.stations) || json.stations.length === 0) throw new Error('stations list is empty');
    if (json.updatedAt == null) throw new Error('updatedAt is null: bundled snapshot, the live BART fetch failed (check BART_API_KEY)');
    return ['pass', `${json.stations.length} stations, live`];
  });

  await check('departures EMBR', '/api/departures/EMBR', ({ res, json }) => {
    expectStatus(res, 200);
    expectJson(json);
    if (json.stale !== false) throw new Error(`stale is ${JSON.stringify(json.stale)}, expected false`);
    if (!Array.isArray(json.platforms)) throw new Error('platforms is not an array');
    if (json.platforms.length === 0) return ['warn', 'no trains: normal overnight'];
    return ['pass', `${json.platforms.length} platform(s), fresh`];
  });

  // Optional extras: BART's feed being down (502) is a warning; anything else wrong is a failure.
  for (const [name, path, field] of [['advisories', '/api/advisories', 'advisories'], ['elevators', '/api/elevators', 'outages']]) {
    await check(name, path, ({ res, json }) => {
      if (res.status === 502) return ['warn', 'BART feed unavailable; optional extra'];
      expectStatus(res, 200);
      expectJson(json);
      if (!Array.isArray(json[field])) throw new Error(`${field} is not an array`);
      return ['pass', `200, ${json[field].length} ${field}`];
    });
  }

  // Error paths: their bodies are scanned for the key too.
  await check('unknown station', '/api/departures/ZZZZ', ({ res }) => {
    expectStatus(res, 404);
    return ['pass', '404'];
  });

  await check('api 404', '/api/nope', ({ res, json }) => {
    expectStatus(res, 404);
    expectJson(json);
    return ['pass', '404 JSON'];
  });

  await check('settings removed', '/api/settings', ({ res }) => {
    expectStatus(res, 404);
    return ['pass', '404'];
  });

  const keyChecked = typeof key === 'string' && key.length > 0;
  if (keyChecked) {
    const variants = [...new Set([key, encodeURIComponent(key)])];
    const leaks = [...new Set(seen.filter(({ text }) => variants.some((v) => text.includes(v))).map(({ path }) => path))];
    if (leaks.length) add('key leak', 'fail', `BART API key found in the response of ${leaks.join(', ')}`);
    else add('key leak', 'pass', `key not found in ${seen.length} bodies and headers`);
  } else {
    add('key leak', 'warn', 'skipped: BART_API_KEY not set');
  }

  return { ok: results.every((r) => r.status !== 'fail'), results, build, keyChecked };
}

async function main() {
  const url = process.argv[2];
  if (!url) {
    console.error('usage: npm run check:deploy -- <baseUrl>   (e.g. https://<project>.vercel.app)');
    process.exitCode = 2;
    return;
  }
  const key = process.env.BART_API_KEY;
  let out;
  try {
    out = await runChecks(url, { key });
  } catch (err) {
    console.error(`check:deploy: ${err.message}`);
    process.exitCode = 2;
    return;
  }
  for (const r of out.results) console.log(`${r.status.toUpperCase()} ${r.name}: ${r.detail}`);
  const count = (s) => out.results.filter((r) => r.status === s).length;
  console.log('');
  console.log(`build: ${out.build ?? 'unknown'}`);
  console.log(out.keyChecked ? 'key-leak check: ran' : 'key-leak check: skipped (BART_API_KEY not set)');
  console.log(`${out.ok ? 'OK' : 'FAILED'}: ${count('pass')} passed, ${count('warn')} warned, ${count('fail')} failed`);
  process.exitCode = out.ok ? 0 : 1;
}

if (import.meta.main) await main();
