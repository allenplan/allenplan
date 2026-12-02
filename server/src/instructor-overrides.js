/**
 * @fileoverview Reviewed RateMyProfessors mappings for teaching-schedule
 * names that automatic matching can't settle. These win over automatic
 * matching.
 *
 *   'Name as on the teaching schedule': <RMP legacy ID>  (from the profile URL,
 *       ratemyprofessors.com/professor/<ID>)
 *   'Name as on the teaching schedule': null  (checked: no RMP profile)
 *
 * GET /v1/status lists the names that still need a decision under
 * ratings.lastRun.unmatched, and the candidates for ambiguous ones under
 * ratings.lastRun.ambiguous. Only add a mapping after confirming who teaches
 * the course (e.g. on the course website).
 */

/** @type {!Object<string, ?number>} */
export const INSTRUCTOR_OVERRIDES = {
  // CSE 332 and CSE 351 (2026-27). The CSE 332 Autumn 2026 staff page names Ruth Anderson, and her
  // RMP reviews are mostly CSE 332 and CSE 351. Not Richard Anderson (reviews mostly CSE 421).
  'R. Anderson': 1356337, // Ruth Anderson
  // CSE 373 and CSE 492J (2026-27). Past CSE 373 and 492J pages list "Champion", and Kasey
  // Champion's RMP reviews are for CSE 373 and CSE 492J. Katelyn Champion has no reviews.
  'Champion': 2380331, // Kasey Champion
};
