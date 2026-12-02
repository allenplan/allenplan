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
export const INSTRUCTOR_OVERRIDES = {};
