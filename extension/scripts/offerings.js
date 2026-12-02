/**
 * @fileoverview Which CSE courses are offered in which quarters, and by whom.
 * The data comes from the AllenPlan offerings Worker (see server/), which
 * scrapes the CSE teaching schedule daily.
 *
 * Reads never wait on the network: getOfferings() returns the cached copy,
 * or the copy bundled with the extension, right away. If the cache is more
 * than a day old, it also starts refreshOfferings() in the background.
 * refreshOfferings() makes at most one request per day and sends
 * If-None-Match, so an unchanged day costs 0 bytes of data.
 */

import {isOfferingsData} from './offering-index.js';

export {isOfferingsData};

export const OFFERINGS_URL =
    'https://allenplan-offerings.baden-schroeder.workers.dev/v1/offerings.json';
export const OFFERINGS_STORAGE_KEY = 'offerings';
export const BUNDLED_OFFERINGS_PATH = 'data/uw_cse_offerings.json';
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

/**
 * Offerings data as served by the Worker (schemaVersion 1):
 * {schemaVersion, year, sourceUrl, sourceLastModified, courses: [{
 *   code: 'CSE 311', title, tag: ('required'|'core'|'capstone'|...|null),
 *   quarters: {Autumn?, Winter?, Spring?}}]}
 * A missing quarter means the course isn't offered then. Otherwise the quarter
 * entry is {status: 'offered', instructors, sections}, {status: 'maybe'},
 * {status: 'joint', department} or {status: 'merged', mergedWith}.
 * @typedef {!Object}
 */
let OfferingsData;

/** @return {!Promise<?{data: OfferingsData, etag: ?string, fetchedAt: number}>} */
async function readCache() {
  const cached = (await chrome.storage.local.get(OFFERINGS_STORAGE_KEY))[OFFERINGS_STORAGE_KEY];
  return isOfferingsData(cached?.data) ? cached : null;
}

/** @type {?Promise<string>} */
let inFlight = null;

/**
 * Fetches the latest offerings if the cached copy is missing or over a day old.
 * Never throws. Errors leave the cached copy untouched.
 * @param {{force: (boolean|undefined), now: (number|undefined)}=} options
 *     force: refresh even if the cache is fresh.
 * @return {!Promise<string>} 'fresh' (skipped), 'updated', 'not-modified' or 'error'.
 */
export function refreshOfferings({force = false, now = Date.now()} = {}) {
  inFlight ??= (async () => {
    try {
      const cached = await readCache();
      if (!force && cached && now - cached.fetchedAt < MAX_AGE_MS) return 'fresh';

      const headers = cached?.etag ? {'If-None-Match': cached.etag} : {};
      const response = await fetch(OFFERINGS_URL, {
        headers, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (response.status === 304 && cached) {
        await chrome.storage.local.set({[OFFERINGS_STORAGE_KEY]: {...cached, fetchedAt: now}});
        return 'not-modified';
      }
      if (!response.ok) throw new Error(`Offerings request failed (${response.status}).`);
      const data = await response.json();
      if (!isOfferingsData(data)) throw new Error('Offerings response has an unexpected format.');
      await chrome.storage.local.set({
        [OFFERINGS_STORAGE_KEY]: {data, etag: response.headers.get('ETag'), fetchedAt: now},
      });
      return 'updated';
    } catch (error) {
      console.warn('AllenPlan: could not refresh course offerings.', error);
      return 'error';
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

/** @return {!Promise<OfferingsData>} The copy shipped with the extension. */
async function loadBundled() {
  const response = await fetch(chrome.runtime.getURL(BUNDLED_OFFERINGS_PATH));
  if (!response.ok) throw new Error('Unable to load the course offerings.');
  return response.json();
}

/**
 * Returns offerings without waiting on the network: the cached copy if there
 * is one, otherwise the bundled copy. Starts a background refresh if needed.
 * @param {{now: (number|undefined)}=} options
 * @return {!Promise<OfferingsData>}
 */
export async function getOfferings({now = Date.now()} = {}) {
  let cached = null;
  try {
    cached = await readCache();
  } catch {
    // Storage unavailable: fall through to the bundled copy.
  }
  if (!cached || now - cached.fetchedAt >= MAX_AGE_MS) refreshOfferings({now});
  return cached ? cached.data : loadBundled();
}
