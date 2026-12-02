/**
 * @fileoverview RateMyProfessors ratings for CSE instructors, keyed by the
 * name used on the CSE teaching schedule ("Weber", "R. Anderson"). The data
 * comes from the AllenPlan Worker (see server/), which refreshes it weekly
 * with RateMyProfessors' permission. Cached as described in remote-cache.js.
 * Nothing is bundled: until the first download, no ratings are shown.
 *
 * Ratings are display-only and never affect which courses are scheduled.
 */

import {createRemoteCache} from './remote-cache.js';

export const RATINGS_URL =
    'https://allenplan-offerings.baden-schroeder.workers.dev/v1/ratings.json';
export const RATINGS_STORAGE_KEY = 'instructorRatings';
const PROFILE_URL = 'https://www.ratemyprofessors.com/professor/';

/**
 * Ratings data as served by the Worker (schemaVersion 1):
 * {schemaVersion, source: 'RateMyProfessors', instructors: {
 *   'Weber': {name: 'Full Name', rmpId: 12345, rating: 4.1, count: 54}}}
 * rating is 0 when count is 0.
 * @param {*} data
 * @return {boolean}
 */
export function isRatingsData(data) {
  return data?.schemaVersion === 1 && data.source === 'RateMyProfessors' &&
      typeof data.instructors === 'object' && data.instructors !== null &&
      !Array.isArray(data.instructors);
}

/**
 * Keeps only well-formed rating fields (also used on data restored from
 * session storage, which can't be trusted).
 * @param {*} entry
 * @return {?{name: string, rmpId: number, rating: number, count: number}}
 */
export function cleanRating(entry) {
  const {name, rmpId, rating, count} = entry ?? {};
  if (!Number.isInteger(rmpId) || rmpId <= 0 || !Number.isInteger(count) || count < 0 ||
      typeof rating !== 'number' || !(rating >= 0 && rating <= 5)) {
    return null;
  }
  return {name: typeof name === 'string' ? name.trim() : '', rmpId, rating, count};
}

/**
 * @param {number} rmpId
 * @return {string} The professor's RateMyProfessors page.
 */
export function profileUrl(rmpId) {
  return `${PROFILE_URL}${encodeURIComponent(String(rmpId))}`;
}

/**
 * Adds `offering.ratings` ({name: rating}) to scheduled courses whose
 * instructors have a rating. Returns new objects; the inputs aren't changed.
 * @param {!Array<!Object>} courses Planned courses (see planDarsSchedule).
 * @param {*} data Ratings data, or null when none is available.
 * @return {!Array<!Object>}
 */
export function attachInstructorRatings(courses, data) {
  if (!isRatingsData(data)) return courses;
  return courses.map((course) => {
    const {offering} = course;
    if (offering?.status !== 'offered' || !Array.isArray(offering.instructors)) return course;
    const ratings = {};
    for (const name of offering.instructors) {
      const rating = Object.hasOwn(data.instructors, name) ? cleanRating(data.instructors[name]) : null;
      if (rating) ratings[name] = rating;
    }
    return Object.keys(ratings).length ? {...course, offering: {...offering, ratings}} : course;
  });
}

const cache = createRemoteCache({
  label: 'instructor ratings',
  url: RATINGS_URL,
  storageKey: RATINGS_STORAGE_KEY,
  isValid: isRatingsData,
});

/**
 * Fetches the latest ratings if the cached copy is missing or over a day old.
 * Never throws.
 * @param {{force: (boolean|undefined), now: (number|undefined)}=} options
 * @return {!Promise<string>} 'fresh' (skipped), 'updated', 'not-modified' or 'error'.
 */
export const refreshRatings = cache.refresh;

/**
 * Returns cached ratings without waiting on the network, or null before the
 * first download. Starts a background refresh if needed.
 * @param {{now: (number|undefined)}=} options
 * @return {!Promise<?Object>}
 */
export const getRatings = cache.get;
