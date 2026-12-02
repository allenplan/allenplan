/**
 * @fileoverview The weekly ratings refresh. Dependencies are injected so the
 * whole flow runs under `node --test` with a fake KV and fetch.
 *
 * Cost per run: 1 KV read (the stored offerings, for instructor names),
 * ~4 RMP requests (one per department in DEPARTMENT_TIERS, plus one if
 * overrides point outside them), 1 KV read and at most 2 KV writes.
 */

import {sha256Hex} from './offerings.js';
import {
  DEPARTMENT_TIERS, instructorNames, matchInstructors, ratingsPayload, validateRatings,
} from './ratings.js';
import {DATA_KEY, DEFAULT_USER_AGENT} from './refresh.js';
import {fetchDepartmentTeachers, fetchTeachersById} from './rmp-client.js';

export const RATINGS_KEY = 'ratings:v1';
export const RATINGS_STATUS_KEY = 'ratings-status:v1';
/** Mondays 14:00 UTC. Must match a cron in wrangler.toml. */
export const RATINGS_CRON = '0 14 * * 1';

/**
 * Fetches RMP ratings for every instructor in the stored offerings, matches
 * them, and stores the result if it changed. Failed or suspicious runs never
 * overwrite the last good ratings.
 * @param {{
 *   kv: !Object,
 *   fetch: function(string, !Object): !Promise<!Response>,
 *   overrides: (!Object<string, ?number>|undefined),
 *   now: (!Date|undefined),
 *   userAgent: (string|undefined),
 * }} deps
 * @return {!Promise<!Object>} Status record (also written to RATINGS_STATUS_KEY).
 */
export async function refreshRatings({
  kv, fetch, overrides = {}, now = new Date(), userAgent = DEFAULT_USER_AGENT,
}) {
  const status = {checkedAt: now.toISOString()};
  try {
    const offerings = await kv.get(DATA_KEY, {type: 'json'});
    if (!offerings) throw new Error('No offerings stored yet, so there are no instructor names.');
    const names = instructorNames(offerings);

    const client = {fetch, userAgent};
    const tiers = [];
    for (const departments of DEPARTMENT_TIERS) {
      const teachers = [];
      for (const departmentId of departments) {
        teachers.push(...await fetchDepartmentTeachers(client, {departmentId}));
      }
      tiers.push(teachers);
    }
    const known = new Set(tiers.flat().map((teacher) => teacher.legacyId));
    const missingIds = Object.values(overrides).filter((id) => Number.isInteger(id) && !known.has(id));
    const extra = await fetchTeachersById(client, missingIds);

    const {instructors, unmatched, ambiguous} = matchInstructors(names, tiers, overrides, extra);
    Object.assign(status, {
      names: names.length, matched: Object.keys(instructors).length, unmatched, ambiguous,
    });
    const problems = validateRatings(names, instructors, tiers[0].length);
    if (problems.length) throw new Error(`Validation failed: ${problems.join('; ')}`);

    const body = JSON.stringify(ratingsPayload(instructors));
    const hash = await sha256Hex(body);
    const previous = (await kv.getWithMetadata(RATINGS_KEY))?.metadata ?? null;
    if (previous?.hash === hash) {
      status.result = 'unchanged';
    } else {
      await kv.put(RATINGS_KEY, body, {metadata: {hash, updatedAt: status.checkedAt}});
      status.result = 'updated';
    }
    status.hash = hash;
  } catch (error) {
    status.result = 'error';
    status.error = String(error?.message ?? error);
  }
  await kv.put(RATINGS_STATUS_KEY, JSON.stringify(status));
  return status;
}
