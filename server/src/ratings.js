/**
 * @fileoverview Pure logic for instructor ratings: which names to look up,
 * matching teaching-schedule names to RateMyProfessors professors, and the
 * payload served to the extension. No network or Worker APIs.
 *
 * The teaching schedule only gives surnames, sometimes with an initial
 * ("Weber", "R. Anderson", "Sh. Wang"). A name is matched automatically only
 * when exactly one person fits. Anything ambiguous is left unmatched for a
 * person to resolve in instructor-overrides.js. Showing the wrong
 * professor's rating is worse than showing none.
 */

export const RATINGS_SCHEMA_VERSION = 1;

/**
 * RMP department IDs at UW, searched in priority order. A name is matched
 * against the first group where anyone has that surname. CSE faculty are
 * mostly filed under Computer Science; a few under the others.
 */
export const DEPARTMENT_TIERS = [
  [11, 95], // Computer Science, Computer Engineering
  [17, 107, 30, 2617], // Engineering, Electrical Engineering, Information Science, HCDE
];

/**
 * @param {*} offerings Offerings data (schemaVersion 1).
 * @return {!Array<string>} Unique instructor names, sorted.
 */
export function instructorNames(offerings) {
  const names = new Set();
  for (const course of Array.isArray(offerings?.courses) ? offerings.courses : []) {
    for (const quarter of Object.values(course?.quarters ?? {})) {
      for (const name of Array.isArray(quarter?.instructors) ? quarter.instructors : []) {
        if (typeof name === 'string' && name.trim()) names.add(name.trim());
      }
    }
  }
  return [...names].sort();
}

/**
 * @param {string} name Teaching-schedule name, e.g. 'Sh. Wang' or 'Kessler Faulkner'.
 * @return {{initial: ?string, surname: string}}
 */
export function parseScheduleName(name) {
  const match = /^([A-Za-z]{1,3})\.\s*(.+)$/.exec(name.trim());
  return match ? {initial: match[1], surname: match[2]} : {initial: null, surname: name.trim()};
}

/**
 * Compares names ignoring case, accents, spaces and punctuation.
 * @param {*} text
 * @return {string}
 */
function normalize(text) {
  return String(text ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
      .toLowerCase().replace(/[^a-z]/g, '');
}

/**
 * @param {!Object} teacher RMP teacher record.
 * @return {{name: string, rmpId: number, rating: number, count: number}}
 */
export function toRating(teacher) {
  const count = Number.isInteger(teacher.numRatings) && teacher.numRatings > 0 ? teacher.numRatings : 0;
  const rating = Number(teacher.avgRating);
  return {
    name: `${teacher.firstName ?? ''} ${teacher.lastName ?? ''}`.trim(),
    rmpId: teacher.legacyId,
    rating: count > 0 && Number.isFinite(rating) ? Math.round(rating * 10) / 10 : 0,
    count,
  };
}

/**
 * Finds the people in a list who fit a schedule name. RMP sometimes has
 * duplicate profiles for one person; those collapse to the one with the most
 * ratings.
 * @param {{initial: ?string, surname: string}} parsed
 * @param {!Array<!Object>} teachers
 * @return {!Array<!Object>} One teacher record per distinct person.
 */
function candidates({initial, surname}, teachers) {
  const people = new Map();
  for (const teacher of teachers) {
    if (normalize(teacher.lastName) !== normalize(surname)) continue;
    if (initial && !normalize(teacher.firstName).startsWith(normalize(initial))) continue;
    const key = `${normalize(teacher.firstName)}|${normalize(teacher.lastName)}`;
    const best = people.get(key);
    if (!best || (teacher.numRatings ?? 0) > (best.numRatings ?? 0)) people.set(key, teacher);
  }
  return [...people.values()];
}

/**
 * Matches teaching-schedule names to RMP professors.
 * @param {!Array<string>} names Teaching-schedule names.
 * @param {!Array<!Array<!Object>>} tiers Teacher records per department tier,
 *     in priority order (see DEPARTMENT_TIERS).
 * @param {!Object<string, ?number>=} overrides Reviewed mappings: name -> RMP
 *     legacy ID, or null for "no RMP profile". These win over automatic matching.
 * @param {!Array<!Object>=} extraTeachers Records fetched by ID for overrides
 *     that aren't in the searched departments.
 * @return {{instructors: !Object<string, !Object>, unmatched: !Array<string>,
 *     ambiguous: !Object<string, !Array<string>>}}
 */
export function matchInstructors(names, tiers, overrides = {}, extraTeachers = []) {
  const byId = new Map([...tiers.flat(), ...extraTeachers].map((t) => [t.legacyId, t]));
  const instructors = {};
  const unmatched = [];
  const ambiguous = {};
  for (const name of names) {
    if (Object.hasOwn(overrides, name)) {
      const id = overrides[name];
      if (id === null) continue; // Reviewed: no RMP profile.
      if (byId.has(id)) instructors[name] = toRating(byId.get(id));
      else unmatched.push(name);
      continue;
    }
    const parsed = parseScheduleName(name);
    let found = [];
    for (const tier of tiers) {
      found = candidates(parsed, tier);
      if (found.length) break;
    }
    if (found.length === 1) {
      instructors[name] = toRating(found[0]);
    } else {
      unmatched.push(name);
      if (found.length > 1) ambiguous[name] = found.map((t) => `${toRating(t).name} (${t.legacyId})`);
    }
  }
  return {instructors, unmatched, ambiguous};
}

/**
 * Sanity checks before stored ratings are replaced.
 * @param {!Array<string>} names Names that were looked up.
 * @param {!Object<string, !Object>} instructors Matched ratings.
 * @param {number} primaryTeachers Teachers returned for the first tier.
 * @return {!Array<string>} Problems found; empty when valid.
 */
export function validateRatings(names, instructors, primaryTeachers) {
  const problems = [];
  if (names.length < 20) problems.push(`only ${names.length} instructor names to look up (< 20)`);
  if (primaryTeachers < 50) problems.push(`only ${primaryTeachers} Computer Science teachers on RMP (< 50)`);
  const matched = Object.keys(instructors).length;
  if (names.length && matched / names.length < 0.4) {
    problems.push(`only ${matched} of ${names.length} instructors matched (< 40%)`);
  }
  return problems;
}

/**
 * @param {!Object<string, !Object>} instructors
 * @return {!Object} The JSON served at /v1/ratings.json.
 */
export function ratingsPayload(instructors) {
  const sorted = Object.fromEntries(Object.entries(instructors).sort(([a], [b]) => a.localeCompare(b)));
  return {schemaVersion: RATINGS_SCHEMA_VERSION, source: 'RateMyProfessors', instructors: sorted};
}
