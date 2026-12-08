/**
 * TTL cache with request coalescing, last-good fallback and failure back-off.
 * get() resolves { value, fetchedAt, stale }. If the loader fails and an earlier value exists,
 * that value is returned with stale: true. With no earlier value the loader's error is thrown.
 * After a failure the loader is not called again for failureTtlMs (default: ttlMs).
 * @param {{ ttlMs: number, failureTtlMs?: number, now?: () => number }} opts
 */
export function createCache({ ttlMs, failureTtlMs = ttlMs, now = Date.now }) {
  const entries = new Map();

  async function load(key, entry, loader) {
    try {
      const value = await loader();
      entry.value = value;
      entry.hasValue = true;
      entry.fetchedAt = now();
      entry.failed = false;
      entry.error = null;
      entry.nextAttemptAt = entry.fetchedAt + ttlMs;
    } catch (err) {
      entry.failed = true;
      entry.error = err;
      entry.nextAttemptAt = now() + failureTtlMs;
    } finally {
      entry.inflight = null;
    }
    return result(entry);
  }

  function result(entry) {
    if (entry.hasValue) return { value: entry.value, fetchedAt: entry.fetchedAt, stale: entry.failed };
    throw entry.error;
  }

  return {
    async get(key, loader) {
      let entry = entries.get(key);
      if (!entry) {
        entry = { hasValue: false, failed: false, nextAttemptAt: 0, inflight: null };
        entries.set(key, entry);
      }
      if (entry.inflight) return entry.inflight;
      if (now() < entry.nextAttemptAt) return result(entry);
      entry.inflight = load(key, entry, loader);
      return entry.inflight;
    },
  };
}
