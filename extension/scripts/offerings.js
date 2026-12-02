/**
 * @fileoverview Which CSE courses are offered in which quarters, and by whom.
 * The data comes from the AllenPlan offerings Worker (see server/), which
 * scrapes the CSE teaching schedule daily. Cached as described in
 * remote-cache.js, with a copy bundled for first use and offline.
 */

import {isOfferingsData} from './offering-index.js';
import {MAX_AGE_MS, createRemoteCache} from './remote-cache.js';

export {MAX_AGE_MS, isOfferingsData};

export const OFFERINGS_URL =
    'https://allenplan-offerings.baden-schroeder.workers.dev/v1/offerings.json';
export const OFFERINGS_STORAGE_KEY = 'offerings';
export const BUNDLED_OFFERINGS_PATH = 'data/uw_cse_offerings.json';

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

const cache = createRemoteCache({
  label: 'course offerings',
  url: OFFERINGS_URL,
  storageKey: OFFERINGS_STORAGE_KEY,
  isValid: isOfferingsData,
  bundledPath: BUNDLED_OFFERINGS_PATH,
});

/**
 * Fetches the latest offerings if the cached copy is missing or over a day old.
 * Never throws. Errors leave the cached copy untouched.
 * @param {{force: (boolean|undefined), now: (number|undefined)}=} options
 * @return {!Promise<string>} 'fresh' (skipped), 'updated', 'not-modified' or 'error'.
 */
export const refreshOfferings = cache.refresh;

/**
 * Returns offerings without waiting on the network: the cached copy if there
 * is one, otherwise the bundled copy. Starts a background refresh if needed.
 * @param {{now: (number|undefined)}=} options
 * @return {!Promise<OfferingsData>}
 */
export const getOfferings = cache.get;
