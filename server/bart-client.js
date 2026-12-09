import { BartError } from './errors.js';

const BASE = 'https://api.bart.gov/api/';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * BART HTTP client. Returns raw parsed JSON. Errors are BartError with short codes only:
 * the URL (which contains the API key) is never put in an error message or logged.
 * Retries once after retryDelayMs on network error, timeout or HTTP 5xx. Not on 4xx,
 * unparseable bodies or BART's HTTP-200 error messages.
 */
export function createClient({ apiKey, fetch: fetchFn = globalThis.fetch, timeoutMs = 5000, retryDelayMs = 500 } = {}) {
  async function attempt(url) {
    let res;
    try {
      res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'application/json' } });
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new BartError(timedOut ? 'timeout' : 'network', { retryable: true });
    }
    if (res.status >= 500) throw new BartError('http_5xx', { retryable: true });
    if (!res.ok) throw new BartError('http_error');
    let body;
    try {
      body = await res.json();
    } catch (err) {
      const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
      throw new BartError(timedOut ? 'timeout' : 'bad_response', { retryable: timedOut });
    }
    if (body?.root?.message?.error) {
      const e = body.root.message.error;
      const text = typeof (Array.isArray(e) ? e[0] : e)?.text === 'string' ? (Array.isArray(e) ? e[0] : e).text : undefined;
      throw new BartError('bart_error', { detail: text });
    }
    return body;
  }

  async function request(endpoint, params) {
    if (!apiKey) throw new BartError('no_api_key');
    const url = `${BASE}${endpoint}?${new URLSearchParams({ ...params, key: apiKey, json: 'y' })}`;
    try {
      return await attempt(url);
    } catch (err) {
      if (!(err instanceof BartError) || !err.retryable) throw err;
      await sleep(retryDelayMs);
      return attempt(url);
    }
  }

  return {
    fetchEtd: (abbr) => request('etd.aspx', { cmd: 'etd', orig: abbr }),
    fetchStations: () => request('stn.aspx', { cmd: 'stns' }),
    fetchAdvisories: () => request('bsa.aspx', { cmd: 'bsa' }),
    fetchElevators: () => request('bsa.aspx', { cmd: 'elev' }),
  };
}
