import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

function isRecord(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * File-backed settings store. The file holds `{ settings, savedAt }`.
 * Writes go to `<file>.tmp` and are renamed into place (atomic, also on Windows), one at a time.
 * @param {{ file: string, now?: () => number }} options
 */
export function createSettingsStore({ file, now = Date.now }) {
  const target = path.resolve(file);
  const tmp = `${target}.tmp`;
  let warned = false;
  let chain = Promise.resolve();

  async function read() {
    let text;
    try {
      text = await readFile(target, 'utf8');
    } catch (err) {
      if (err?.code !== 'ENOENT') warnOnce(err);
      return { settings: null, savedAt: null };
    }
    try {
      const data = JSON.parse(text);
      if (!isRecord(data) || !isRecord(data.settings) || typeof data.savedAt !== 'string') {
        throw new TypeError('bad shape');
      }
      return { settings: data.settings, savedAt: data.savedAt };
    } catch (err) {
      warnOnce(err);
      return { settings: null, savedAt: null };
    }
  }

  // Only the error name is logged: never the path contents or the message (which can quote the file).
  function warnOnce(err) {
    if (warned) return;
    warned = true;
    console.warn(`settings file unreadable, ignoring it: ${err?.name ?? 'Error'}`);
  }

  function write(settings) {
    const run = async () => {
      const record = { settings, savedAt: new Date(now()).toISOString() };
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
      await rename(tmp, target);
      return record;
    };
    const result = chain.then(run, run);
    chain = result.catch(() => {});
    return result;
  }

  return { read, write };
}

/** In-memory store with the same interface (used by --mock and tests). */
export function createMemoryStore({ now = Date.now } = {}) {
  let record = { settings: null, savedAt: null };
  return {
    async read() {
      return { settings: record.settings && { ...record.settings }, savedAt: record.savedAt };
    },
    async write(settings) {
      record = { settings: { ...settings }, savedAt: new Date(now()).toISOString() };
      return { settings: { ...record.settings }, savedAt: record.savedAt };
    },
  };
}
