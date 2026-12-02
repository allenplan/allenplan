/**
 * @fileoverview Looks up when a catalog course is offered, using the CSE
 * teaching schedule data (see offerings.js). Pure functions only, no browser APIs.
 *
 * Rules used by the planner:
 * - 'offered' (instructor named, or "x" / "tbd") and 'joint' (taught through
 *   another department, e.g. ECE) count as offered.
 * - 'maybe' ("x?" on the teaching schedule) counts as offered, but the results
 *   page labels it as unconfirmed.
 * - 'merged' (folded into another course that quarter), or no entry at all,
 *   counts as not offered.
 * - Quarters outside the schedule's academic year are unknown and are not
 *   restricted. The planner adds a warning for them instead.
 * - Only CSE courses are on the teaching schedule. Other departments' courses
 *   (E E 205, SOC 225, ...) are unknown and are not restricted.
 */

/**
 * Checks offerings data (schemaVersion 1, as served by the offerings Worker)
 * before it's cached or used.
 * @param {*} data
 * @return {boolean}
 */
export function isOfferingsData(data) {
  return data?.schemaVersion === 1 && typeof data.year === 'string' &&
      Array.isArray(data.courses) && data.courses.length > 0 &&
      data.courses.every((course) => typeof course?.code === 'string' &&
          typeof course.quarters === 'object' && course.quarters !== null);
}

/**
 * Splits a planner quarter label.
 * @param {string} label e.g. 'Winter 2027', or 'Winter' with no year.
 * @return {?{season: string, academicYear: ?string}} academicYear is null when
 *     the label has no year. Returns null for unrecognized labels.
 */
export function parseQuarter(label) {
  const match = /^(Autumn|Winter|Spring)(?:\s+(\d{4}))?$/.exec(String(label).trim());
  if (!match) return null;
  const [, season, yearText] = match;
  if (!yearText) return {season, academicYear: null};
  const year = Number(yearText);
  const start = season === 'Autumn' ? year : year - 1;
  return {season, academicYear: `${start}-${start + 1}`};
}

/**
 * @param {string} code e.g. 'CSE 481SYS'.
 * @return {string} The catalog code, e.g. 'CSE 481'.
 */
function baseCode(code) {
  return /^CSE \d{3}/.exec(code)?.[0] ?? code;
}

/**
 * Combines one quarter's entries for a course. More than one entry can apply
 * when the teaching schedule lists topic variants such as 481SYS and 481D.
 * @param {!Array<!Object>} cells Quarter entries ({status, ...}).
 * @return {?Object} {status: 'offered', instructors}, {status: 'joint',
 *     department}, {status: 'maybe'}, or null if not offered.
 */
function combine(cells) {
  const offered = cells.filter((cell) => cell.status === 'offered');
  if (offered.length) {
    const instructors = [...new Set(offered.flatMap((cell) =>
      Array.isArray(cell.instructors) ? cell.instructors : []))];
    return {status: 'offered', instructors};
  }
  const joint = cells.find((cell) => cell.status === 'joint');
  if (joint) return {status: 'joint', department: String(joint.department ?? '')};
  if (cells.some((cell) => cell.status === 'maybe')) return {status: 'maybe'};
  return null;
}

/**
 * @param {string} code Catalog code.
 * @return {boolean} Whether the CSE teaching schedule would list the course.
 */
function coversCourse(code) {
  return /^CSE \d{3}/.test(code);
}

/** Offering lookups for planner quarters. */
export class OfferingIndex {
  /**
   * @param {*} data Offerings data. Anything invalid gives an empty index that
   *     restricts nothing.
   */
  constructor(data) {
    /** @type {?string} Academic year covered, e.g. '2026-2027'. */
    this.year = isOfferingsData(data) ? data.year : null;
    /** @private {!Map<string, !Array<!Object>>} */
    this.exact_ = new Map();
    /** @private {!Map<string, !Array<!Object>>} */
    this.variants_ = new Map();
    for (const course of this.year ? data.courses : []) {
      for (const [map, key] of [[this.exact_, course.code], [this.variants_, baseCode(course.code)]]) {
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(course);
      }
    }
  }

  /**
   * @param {string} quarter Planner quarter label.
   * @return {boolean} Whether this index knows what's offered that quarter.
   */
  covers(quarter) {
    const parsed = parseQuarter(quarter);
    return this.year !== null && parsed !== null &&
        (parsed.academicYear === null || parsed.academicYear === this.year);
  }

  /**
   * @param {string} code Catalog code, e.g. 'CSE 311'.
   * @param {string} quarter Planner quarter label.
   * @return {?Object} The offering, or null if the course isn't offered or the
   *     quarter isn't covered. Exact codes take precedence over topic variants.
   */
  get(code, quarter) {
    if (!this.covers(quarter) || !coversCourse(code)) return null;
    const {season} = parseQuarter(quarter);
    const entries = this.exact_.get(code) ?? this.variants_.get(code) ?? [];
    return combine(entries.map((course) => course.quarters[season]).filter(Boolean));
  }

  /**
   * @param {string} code
   * @param {string} quarter
   * @return {boolean} False only for a CSE course in a covered quarter that
   *     isn't offered then.
   */
  isOffered(code, quarter) {
    return !this.covers(quarter) || !coversCourse(code) || this.get(code, quarter) !== null;
  }
}
