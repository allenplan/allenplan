/**
 * @fileoverview Keeps a copy of a JSON document from the AllenPlan Worker in
 * chrome.storage.local, for data that changes rarely (course offerings,
 * instructor ratings).
 *
 * Reads never wait on the network: get() returns the cached copy (or a
 * bundled fallback) right away. If the cache is more than a day old, it also
 * starts refresh() in the background. refresh() makes at most one request at
 * a time and sends If-None-Match, so an unchanged day costs 0 bytes of data.
 */

export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

/**
 * @param {{
 *   label: string,
 *   url: string,
 *   storageKey: string,
 *   isValid: function(*): boolean,
 *   bundledPath: (string|undefined),
 * }} options label is used in console warnings. bundledPath is an extension
 *     file to use before the first download; without it, get() returns null.
 * @return {{
 *   get: function({now: (number|undefined)}=): !Promise<*>,
 *   refresh: function({force: (boolean|undefined), now: (number|undefined)}=): !Promise<string>,
 * }}
 */
export function createRemoteCache({label, url, storageKey, isValid, bundledPath}) {
  /** @return {!Promise<?{data: *, etag: ?string, fetchedAt: number}>} */
  async function readCache() {
    const cached = (await chrome.storage.local.get(storageKey))[storageKey];
    return isValid(cached?.data) ? cached : null;
  }

  /** @type {?Promise<string>} */
  let inFlight = null;

  /**
   * Fetches the latest copy if the cached one is missing or over a day old.
   * Never throws. Errors leave the cached copy untouched.
   * @param {{force: (boolean|undefined), now: (number|undefined)}=} options
   *     force: refresh even if the cache is fresh.
   * @return {!Promise<string>} 'fresh' (skipped), 'updated', 'not-modified' or 'error'.
   */
  function refresh({force = false, now = Date.now()} = {}) {
    inFlight ??= (async () => {
      try {
        const cached = await readCache();
        if (!force && cached && now - cached.fetchedAt < MAX_AGE_MS) return 'fresh';

        const headers = cached?.etag ? {'If-None-Match': cached.etag} : {};
        const response = await fetch(url, {
          headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        if (response.status === 304 && cached) {
          await chrome.storage.local.set({[storageKey]: {...cached, fetchedAt: now}});
          return 'not-modified';
        }
        if (!response.ok) throw new Error(`Request for ${label} failed (${response.status}).`);
        const data = await response.json();
        if (!isValid(data)) throw new Error(`Response for ${label} has an unexpected format.`);
        await chrome.storage.local.set({
          [storageKey]: {data, etag: response.headers.get('ETag'), fetchedAt: now},
        });
        return 'updated';
      } catch (error) {
        console.warn(`AllenPlan: could not refresh ${label}.`, error);
        return 'error';
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  }

  /** @return {!Promise<*>} The copy shipped with the extension. */
  async function loadBundled() {
    const response = await fetch(chrome.runtime.getURL(bundledPath));
    if (!response.ok) throw new Error(`Unable to load the ${label}.`);
    return response.json();
  }

  /**
   * Returns the data without waiting on the network: the cached copy if there
   * is one, otherwise the bundled copy (or null). Starts a background refresh
   * if needed.
   * @param {{now: (number|undefined)}=} options
   * @return {!Promise<*>}
   */
  async function get({now = Date.now()} = {}) {
    let cached = null;
    try {
      cached = await readCache();
    } catch {
      // Storage unavailable: fall through to the bundled copy.
    }
    if (!cached || now - cached.fetchedAt >= MAX_AGE_MS) refresh({now});
    if (cached) return cached.data;
    return bundledPath ? loadBundled() : null;
  }

  return {get, refresh};
}
