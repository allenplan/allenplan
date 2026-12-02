import csCoreCatalog from '../data/uw_cse_core_courses.json' with {type: 'json'};

const WEEKDAYS = ['M', 'T', 'W', 'Th', 'F', 'Sa', 'Su'];

/**
 * Whether a quarter label is one the bundled section data covers (Winter 2027).
 * @param {string} quarter e.g. 'Winter 2027', or 'Winter' with no year.
 * @return {boolean}
 */
export function isSectionDataQuarter(quarter) {
  return /^Winter(?: 2027)?$/i.test(String(quarter).trim());
}

/** Find a compatible choice of lecture and quiz sections for the entire course set. */
function assignSections(graph, codes) {
  const choices = codes
      .filter((code) => graph.hasSectionOptions?.(code) ?? true)
      .map((code) => ({code, options: graph.getSectionOptions(code)}))
      .sort((a, b) => a.options.length - b.options.length);
  const selected = new Map();
  const occupied = [];
  const overlaps = (a, b) => a.start_time < b.end_time && b.start_time < a.end_time &&
      a.days.some((day) => b.days.includes(day));

  function search(index) {
    if (index === choices.length) return true;
    const {code, options} = choices[index];
    for (const {lecture, quiz} of options) {
      const meetings = [...(lecture.meetings ?? []), ...(quiz?.meetings ?? [])];
      if (meetings.some((meeting, i) => occupied.some((other) => overlaps(meeting, other)) ||
          meetings.slice(0, i).some((other) => overlaps(meeting, other)))) continue;
      selected.set(code, {lecture, quiz});
      occupied.push(...meetings);
      if (search(index + 1)) return true;
      occupied.length -= meetings.length;
      selected.delete(code);
    }
    return false;
  }

  return search(0) ? codes.filter((code) => selected.has(code))
      .map((code) => ({code, ...selected.get(code)})) : null;
}

/** Expand section meetings into a weekly list ordered by weekday and start time. */
function buildWeeklySchedule(sections) {
  return sections.flatMap(({code, lecture, quiz}) => [lecture, quiz].filter(Boolean)
      .flatMap(({section, type, sln, meetings = []}) => meetings.flatMap((meeting) =>
        meeting.days.map((day) => ({
          day, code, section, type, sln, start_time: meeting.start_time, end_time: meeting.end_time,
        })))))
      .sort((a, b) => WEEKDAYS.indexOf(a.day) - WEEKDAYS.indexOf(b.day) ||
        a.start_time.localeCompare(b.start_time));
}

const csCoreCourses = csCoreCatalog.filter(({code}) => code !== 'CSE 331');
const csCapstones = ['CSE 428', 'CSE 460', 'CSE 475', 'CSE 481', 'CSE 482'];

let savedMajor;
if (globalThis.location?.protocol === 'chrome-extension:' &&
    globalThis.location.pathname === '/pages/schedule.html') {
  const key = 'importedDarsInfo';
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Object.hasOwn(changes, key)) {
      changed = true;
      savedMajor = changes[key].newValue?.major;
    }
  });
  try {
    const saved = await chrome.storage.local.get(key);
    if (!changed) savedMajor = saved[key]?.major;
  } catch {
  }
}

/** Count distinct courses in the narrowest slots first and sum their credits. */
function csCoreBalance(codes, graph) {
  let upper = 0;
  let core = 0;
  let capstones = 0;
  let credits = 0;
  for (const entry of csCoreCourses) {
    if (!codes.has(entry.code) && !entry.cross_listed?.some((alias) => codes.has(alias))) continue;
    core++;
    if (/^CSE [4-9]\d{2}$/.test(entry.code)) upper++;
    credits += graph.getCourse(entry.code)?.credits ?? entry.credits;
  }
  for (const code of csCapstones) {
    if (!codes.has(code) && !(code === 'CSE 475' && codes.has('E E 475'))) continue;
    capstones++;
    credits += graph.getCourse(code)?.credits ?? 5;
  }
  const upperUsed = Math.min(4, upper);
  const additionalUsed = Math.min(2, core - upperUsed);
  return [
    4 - upperUsed, 2 - additionalUsed,
    Math.max(0, 1 - (core - upperUsed - additionalUsed + capstones)),
    Math.max(0, 33 - credits),
  ];
}

/** Add qualifying goals that fit alongside the existing three-quarter plan. */
function planCsCore(graph, completed, quarters, options) {
  const done = new Set(completed);
  for (const {code, cross_listed: aliases = []} of csCoreCourses) {
    if (done.has(code) || aliases.some((alias) => done.has(alias))) {
      done.add(code);
      aliases.forEach((alias) => done.add(alias));
    }
  }
  if (done.has('E E 475')) done.add('CSE 475');
  const goals = [...options.desired];
  const planFor = (desired) => ScheduleCalculator.planQuarters(
      graph, done, quarters, {...options, desired, csCore: false});
  const placed = (plan) => new Set(plan.flatMap(({courses}) => courses));
  const balanceFor = (codes) => csCoreBalance(new Set([...done, ...codes]), graph);
  const candidates = [...csCoreCourses.map(({code}) => code), ...csCapstones]
      .filter((code) => !done.has(code) && graph.getCourse(code)?.schedulable);
  const maxCredits = Math.max(1, ...candidates.map((code) => graph.getCourse(code).credits));
  let plan = planFor(goals);
  let planned = placed(plan);
  let balance = balanceFor(planned);
  while (balance.some((amount) => amount > 0)) {
    let best;
    for (const code of candidates) {
      if (planned.has(code)) continue;
      if (csCapstones.includes(code) && balance[2] === 0) continue;
      const trial = planFor([...goals, code]);
      const codes = placed(trial);
      if (!codes.has(code) || [...planned].some((placedCode) => !codes.has(placedCode))) continue;
      const remaining = balanceFor(codes);
      const priority = remaining.findIndex((amount, index) => amount < balance[index]);
      if (priority < 0) continue;
      const [upper, additional, finalSlot, credits] = remaining;
      const size = codes.size + Math.max(upper + additional + finalSlot, Math.ceil(credits / maxCredits));
      if (!best || priority < best.priority || (priority === best.priority &&
          (size < best.size || (size === best.size && credits < best.remaining[3])))) {
        best = {code, trial, codes, remaining, priority, size};
      }
    }
    if (!best) break;
    goals.push(best.code);
    plan = best.trial;
    planned = best.codes;
    balance = best.remaining;
  }
  return plan;
}

/**
 * Scoring (per course, additive):
 *   desired course            +100
 *   prereq for desired course +10, plus its remaining chain height (so the start of a long chain
 *                              beats a prerequisite that has slack)
 *   fundamental course        +2
 *   core course               +1
 */
export const WEIGHTS = { desired: 100, prereq: 10, fundamental: 2, core: 1 };

/** Room for placeholders in a quarter when no maxTotalCourses / maxTotalCredits is given. */
export const DEFAULT_MAX_TOTAL_COURSES = 5;
export const DEFAULT_MAX_TOTAL_CREDITS = 18;

const LANGUAGE_COURSE_CREDITS = 5;
const LANGUAGE_SEQUENCE_QUARTERS = 3;
const LANGUAGE_SEQUENCE_CREDITS = LANGUAGE_COURSE_CREDITS * LANGUAGE_SEQUENCE_QUARTERS;

// Temporary equivalences for Computer Engineering requirements. Completing either course in a
// group satisfies the other course wherever the schedule calculator checks completion.
const COMPLETION_EQUIVALENCES = [
  ['E E 205', 'E E 215'],
  ['CSE 371', 'E E 371'],
  ['CSE 403', 'CSE 474', 'E E 474', 'CSE 480', 'CSE 484'],
];

/** Adds every hard-coded equivalent of a completed course to the internal completed set. */
export function addEquivalentCompletions(completed) {
  for (const group of COMPLETION_EQUIVALENCES) {
    if (group.some((code) => completed.has(code))) {
      group.forEach((code) => completed.add(code));
    }
  }
}

/**
 * Non-CSE credit requirements from the UW College of Arts & Sciences degree page
 * (https://www.washington.edu/students/gencat/program/S/college_arts_sciences.html).
 *
 * Course types: ENGL (English composition), LANG (foreign language), RSN (reasoning), W (additional
 * writing), A&H, SSc, NSc (the three areas of inquiry), AOI (the 15 areas-of-inquiry credits that
 * may come from any of the three areas, on top of the 20 required in each) and DIV (diversity).
 *
 * Not modeled: the major, an optional minor, and the free electives that bring the total to 180.
 *
 * @param {object} [options]
 * @param {number} [options.divCredits=5] 3 for students admitted before autumn quarter 2023
 * @param {number} [options.langCredits=0] 0-15, depending on placement or high school background
 * @returns {{type: string, label: string, credits: number, flexOf?: string[]}[]} A requirement with
 * `flexOf` is met by credits beyond the 20-credit minimum of those types, and is only suggested
 * once they are all filled.
 */
export function genEdRequirements({ divCredits = 5, langCredits = 0 } = {}) {
  return [
    { type: 'ENGL', label: 'English composition', credits: 5 },
    { type: 'LANG', label: 'Foreign language', credits: langCredits },
    { type: 'RSN', label: 'Reasoning', credits: 5 },
    { type: 'W', label: 'Writing', credits: 10 },
    { type: 'A&H', label: 'Arts & Humanities', credits: 20 },
    { type: 'SSc', label: 'Social Sciences', credits: 20 },
    { type: 'NSc', label: 'Natural Sciences', credits: 20 },
    { type: 'AOI', label: 'Areas of Inquiry (any area)', credits: 15, flexOf: ['A&H', 'SSc', 'NSc'] },
    { type: 'DIV', label: 'Diversity', credits: divCredits },
  ];
}

/**
 * Counts taken gen-ed credits by type, including courses that satisfy multiple types.
 * @param {[string, string|string[], number][]} takenGenEds
 * @returns {Map<string, number>}
 */
function countGenEdCredits(takenGenEds) {
  const earned = new Map();
  for (const entry of takenGenEds) {
    if (!Array.isArray(entry) || entry.length < 3) {
      throw new TypeError(`takenGenEds entries must be [name, courseType, credits]; got ${JSON.stringify(entry)}`);
    }
    const [name, courseType, rawCredits] = entry;
    const credits = Number(rawCredits);
    if (!Number.isFinite(credits) || credits < 0) {
      throw new TypeError(`takenGenEds credits for ${JSON.stringify(name)} must be a non-negative number; got ${JSON.stringify(rawCredits)}`);
    }
    for (const type of new Set([courseType].flat().map((type) => isLanguageType(type) ? 'LANG' : type))) {
      earned.set(type, (earned.get(type) ?? 0) + credits);
    }
  }
  return earned;
}

/**
 * How many credits are still needed in each requirement type.
 *
 * Each taken course is `[name, courseType, credits]`. `courseType` is a type like 'A&H', or an
 * array of types when one course satisfies several (['A&H', 'W']); its credits count toward every
 * type listed. Types that aren't in `requirements` are ignored.
 *
 * @param {[string, string|string[], number][]} takenGenEds
 * @param {{type: string, credits: number, flexOf?: string[]}[]} [requirements]
 * @returns {Map<string, number>} type -> credits still needed (0 when met), in requirement order
 * @throws {TypeError} when an entry isn't `[name, courseType, credits]` with a non-negative number
 */
export function remainingGenEdCredits(takenGenEds, requirements = genEdRequirements()) {
  const earned = countGenEdCredits(takenGenEds);
  const earnedIn = (type) => earned.get(type) ?? 0;
  const required = new Map(requirements.map((r) => [r.type, r.credits]));

  const needs = new Map();
  for (const { type, credits, flexOf } of requirements) {
    let have = earnedIn(type);
    for (const other of flexOf ?? []) {
      have += Math.max(0, earnedIn(other) - (required.get(other) ?? 0));
    }
    needs.set(type, Math.max(0, credits - have));
  }
  return needs;
}

/** Upper-case type -> readable name, e.g. 'SSC' -> 'Social Sciences'. */
function friendlyNames() {
  return new Map(genEdRequirements().map((r) => [r.type.toUpperCase(), r.label]));
}

/** Normalizes a DARS-style row's `courseType` (a type or an array of types) to upper-case types. */
function typesOf(requirement) {
  return [requirement?.courseType ?? []].flat().map((type) => String(type).trim().toUpperCase());
}

/**
 * Whether a type names the language requirement in the planner or in DARS.
 * @param {*} type course type
 * @returns {boolean}
 */
export function isLanguageType(type) {
  const normalized = String(type).trim().toUpperCase();
  return normalized === 'LANG' || normalized === 'FORLANG';
}

/**
 * Separates DARS-style remaining requirements into the rows `resolveRequirements()` understands
 * and the non-CSE category rows it can't pick courses for, e.g. `{name: 'XXX', courseType:
 * ['A&H', 'SSC', 'NSC'], credits: 15}`. Without this, the resolver warns "no supported course
 * choices are available" for every such row.
 *
 * Pass `resolverRequirements` to the resolver and `genEds` to `planQuarters` as `remainingGenEds`.
 * A row is a gen-ed row when its name is XXX and its types don't include CSE; everything else,
 * including XXX (CSE) electives and specific course codes, is left for the resolver untouched.
 *
 * @param {Array<string|object>} requirements remaining requirements
 * @param {number} [earnedLangCredits=0] credits to deduct from DARS's full FORLANG requirement
 * @returns {{
 *   resolverRequirements: Array<string|object>,
 *   genEds: {courseType: string[], credits: number}[],
 *   warnings: string[],
 * }} gen-ed rows with a missing or non-positive credit total are dropped with a warning
 */
export function splitGenEdRequirements(requirements, earnedLangCredits = 0) {
  const resolverRequirements = [];
  const genEds = [];
  const warnings = [];
  for (const requirement of requirements) {
    const value = typeof requirement === 'string' ? requirement : requirement?.code ?? requirement?.name;
    const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toUpperCase() : '';
    const types = typesOf(requirement);
    if (name !== 'XXX' || types.length === 0 || types.includes('CSE')) {
      resolverRequirements.push(requirement);
      continue;
    }
    let credits = Number(requirement.credits);
    if (!Number.isFinite(credits) || credits <= 0) {
      warnings.push(`XXX (${types.join('/')}): a positive credit total is needed to place a placeholder.`);
      continue;
    }
    // The DARS scraper emits the full 15-credit FORLANG requirement while it is still outstanding.
    if (types.length === 1 && types[0] === 'FORLANG' && credits === LANGUAGE_SEQUENCE_CREDITS) {
      credits = Math.max(0, credits - earnedLangCredits);
      if (credits === 0) continue;
    }
    genEds.push({ courseType: types.map((type) => type === 'FORLANG' ? 'LANG' : type), credits });
  }
  return { resolverRequirements, genEds, warnings };
}

/**
 * What the planner still has to place: one entry per requirement, with `need` credits remaining.
 * `waitFor` lists types that must be filled before this one is suggested.
 */
function buildGenEdNeeds({ takenGenEds, remainingGenEds, requirements }) {
  if (remainingGenEds !== null) {
    // Rows are already "remaining", so nothing is subtracted. A row with several types means
    // credits from any one of them; rows with the same types are pooled.
    const friendly = friendlyNames();
    const pooled = new Map();
    for (const row of remainingGenEds) {
      const types = typesOf(row).map((type) => type === 'FORLANG' ? 'LANG' : type);
      const credits = Number(row?.credits);
      if (types.length === 0 || !Number.isFinite(credits) || credits <= 0) {
        throw new TypeError(`remainingGenEds rows need courseType and positive credits; got ${JSON.stringify(row)}`);
      }
      const type = types.join('/');
      if (pooled.has(type)) {
        pooled.get(type).need += credits;
      } else {
        pooled.set(type, { type, label: types.map((t) => friendly.get(t) ?? t).join(' / '), need: credits, waitFor: [] });
      }
    }
    return [...pooled.values()];
  }
  const remaining = remainingGenEdCredits(takenGenEds, requirements);
  return requirements.map((r) => ({ type: r.type, label: r.label, need: remaining.get(r.type), waitFor: r.flexOf ?? [] }));
}

/**
 * Places the required courses of the language sequence in consecutive quarters with room.
 * A first-quarter start requires a place in all three quarters.
 */
function planLanguageCredits(plan, need, start, placeholderCredits, courseCap, creditCap) {
  const placements = [];
  if (placeholderCredits <= 0) return placements;
  const end = Math.min(plan.length, LANGUAGE_SEQUENCE_QUARTERS);
  for (let index = start; index < end && need > 0; index++) {
    const { courses, credits } = plan[index];
    const size = Math.min(LANGUAGE_COURSE_CREDITS, placeholderCredits, need);
    if (courses.length >= courseCap || credits + size > creditCap) break;
    placements[index] = size;
    need -= size;
  }
  return start === 0 && placements.length !== LANGUAGE_SEQUENCE_QUARTERS ? [] : placements;
}

/**
 * The schedule calculator.
 */
export class ScheduleCalculator {
  /**
   * Score every eligible course.
   *
   * @param {CourseGraph} graph
   * @param {Set<string>} completed
   * @param {object} goals
   * @param {string[]} goals.desired
   * @param {Set<string>} goals.fundamental
   * @param {Set<string>} goals.core
   * @returns {Map<string, number>} eligible course -> score
   */
  static scoreEligible(graph, completed, { desired, fundamental, core }) {
    // Creates a map of all the cheapest requirement chains for every desired course.
    const memo = new Map();
    const needed = new Set();
    const edges = new Map();
    for (const target of desired) {
      const req = graph.requiredFor(target, completed, memo);
      req.courses.forEach((c) => needed.add(c));
      req.edges.forEach((tos, from) => {
        if (!edges.has(from)) edges.set(from, new Set());
        tos.forEach((to) => edges.get(from).add(to));
      });
    }

    // dist(c) = length of the longest chain from course c to a desired course.
    const dists = new Map();
    const dist = (c) => {
      if (dists.has(c)) return dists.get(c);
      let h = 1;
      for (const next of edges.get(c) ?? []) {
        h = Math.max(h, 1 + dist(next))
      }
      dists.set(c, h);
      return h;
    };

    // Score courses with weights, and distance
    const scores = new Map();
    for (const code of graph.getEligibleCourses(completed)) {
      let score = 0;
      if (desired.includes(code)) {
        score += WEIGHTS.desired;
      } else if (needed.has(code)) {
        score += WEIGHTS.prereq + dist(code);
      }
      if (fundamental.has(code)) score += WEIGHTS.fundamental;
      if (core.has(code)) score += WEIGHTS.core;
      scores.set(code, score);
    }

    return scores;
  }

  /**
   * Pick the best set of courses for one quarter.
   *
   * Scores are additive and courses chosen in the same quarter can't be prerequisites of each other
   * (eligibility is computed from *previous* quarters), so with only a course-count cap the answer
   * is simply the top-k by score. The branch-and-bound below also respects a credit cap and an
   * optional pairwise and whole-set constraints. It stays
   * fast because candidates are sorted by score and a branch is cut as soon as even taking the best
   * remaining courses can't beat the incumbent.
   *
   * @param {Map<string, number>} scores
   * @param {object} options
   * @param {number} options.maxCourses
   * @param {number} [options.maxCredits]
   * @param {(code: string) => number} [options.credits]
   * @param {(a: string, b: string) => boolean} [options.conflicts]
   * @param {function(string[]): boolean} [options.canSchedule] Checks feasibility of a course set.
   * @param {boolean} [options.includeZeroScore=false] pad with courses that advance no goal e.g.,
   *                                                   seminar classes
   * @returns {{courses: string[], score: number}}
   */
  static bestSchedule(
    scores,
    { maxCourses, maxCredits = Infinity, credits = () => 0, conflicts = () => false,
      canSchedule = () => true, includeZeroScore = false },
  ) {
    // Sort and filter candidates by score
    const candidates = [...scores.entries()]
      .filter(([, s]) => includeZeroScore || s > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

    let best = { courses: [], score: 0 };
    const chosen = [];

    // Calculate best possible score
    const upperBound = (start, slots) => {
      let sum = 0;
      for (let i = start; i < candidates.length && slots > 0; i++, slots--) {
        sum += candidates[i][1];
      }
      return sum;
    };

    const search = (start, score, creditsUsed) => {
      if (score > best.score) best = { courses: [...chosen], score };
      if (chosen.length === maxCourses) return;
      for (let i = start; i < candidates.length; i++) {
        // Score cannot be higher, kill this path
        if (score + upperBound(i, maxCourses - chosen.length) <= best.score) return;
        const [code, s] = candidates[i];
        const cr = credits(code);
        if (creditsUsed + cr > maxCredits) continue;
        if (chosen.some((other) => conflicts(code, other))) continue;
        chosen.push(code);
        if (canSchedule(chosen)) search(i + 1, score + s, creditsUsed + cr);
        chosen.pop();
      }
    };

    search(0, 0, 0);

    // Optionally pad schedule with no-goal courses, which have score 0
    if (includeZeroScore) {
      const picked = new Set(best.courses);
      let creditsUsed = best.courses.reduce((sum, c) => sum + credits(c), 0);
      for (const [code] of candidates) {
        if (best.courses.length >= maxCourses) break;
        if (picked.has(code)) continue;
        const cr = credits(code);
        if (creditsUsed + cr > maxCredits) continue;
        if (best.courses.some((other) => conflicts(code, other))) continue;
        if (!canSchedule([...best.courses, code])) continue;
        best.courses.push(code);
        picked.add(code);
        creditsUsed += cr;
      }
    }

    return best;
  }

  /**
   * Calculate the best schedule for multiple consecutive quarters.
   *
   * @param {CourseGraph} graph
   * @param {Set<string>|string[]} completed
   * @param {string[]} quarters labels, in order, e.g. ['Winter 2027', 'Spring 2027']
   * @param {object} options
   * @param {string[]} options.desired
   * @param {Set<string>} [options.fundamental]
   * @param {Set<string>} [options.core]
   * @param {boolean} [options.csCore] Plan the standard CS core requirements.
   * @param {boolean} [options.computerEngineering=false] treat CE alternative and cross-listed
   * courses as equivalent completions
   * @param {number} [options.maxCourses=3] most CSE courses in one quarter
   * @param {number} [options.maxCredits=18] most CSE credits in one quarter
   * @param {number} [options.maxTotalCourses] most courses of any kind in one quarter (CSE courses
   * plus placeholders). When given it also limits CSE courses; when omitted it doesn't, and
   * placeholders use DEFAULT_MAX_TOTAL_COURSES.
   * @param {number} [options.maxTotalCredits] same, for credits (DEFAULT_MAX_TOTAL_CREDITS)
   * @param {(a: string, b: string) => boolean} [options.conflicts]
   * @param {boolean} [options.includeTimes] Use section data for Winter 2027 (also accepts Winter).
   * @param {(code: string, quarter: string) => boolean} [options.isOffered] whether a course can be
   * taken in a quarter (e.g. from the CSE teaching schedule). Courses it rejects are skipped that
   * quarter and stay eligible for later ones. When omitted, every course is offered every quarter.
   * @param {[string, string|string[], number][]} [options.takenGenEds] non-CSE courses already taken,
   * each `[name, courseType, credits]`. Passing this (even as `[]`) turns on placeholders for the
   * types that still need credits; leaving it out gives the original CSE-only plan.
   * @param {{courseType: string|string[], credits: number}[]} [options.remainingGenEds] gen-ed credits
   * still needed, as returned in `genEds` by splitGenEdRequirements() from DARS rows. These are
   * already net of what was taken and override the calculated credit balance. A row with several
   * types (['A&H', 'SSC', 'NSC']) accepts credits from any of them and joins its types with '/'.
   * @param {object[]} [options.requirements=genEdRequirements()] the requirements to plan for
   * @param {number} [options.earnedLangCredits] completed language credits when known from DARS.
   * Otherwise, use `takenGenEds` or infer progress from the remaining credits in a 15-credit sequence.
   * @param {number} [options.placeholderCredits=5] credits in a full-size placeholder
   * @returns {{quarter: string, courses: string[], credits: number}[]} `courses` and `credits` cover
   * CSE courses only. With `takenGenEds`, each quarter also has `placeholders`
   * (`{type, label, credits}[]`), `totalCredits` and `totalCourses`, which include the placeholders.
   */
  static planQuarters(graph, completed, quarters, options) {
    const csCore = options.csCore ?? (options.remainingGenEds != null &&
        !options.computerEngineering && savedMajor === 'Computer Science');
    if (csCore) return planCsCore(graph, completed, quarters, options);
    const {
      desired,
      fundamental = new Set(),
      core = new Set(),
      computerEngineering = false,
      maxCourses = 3,
      maxCredits = 18,
      maxTotalCourses,
      maxTotalCredits,
      conflicts,
      includeTimes = graph.hasSectionData,
      isOffered = null,
      takenGenEds = null,
      remainingGenEds = null,
      requirements = genEdRequirements(),
      placeholderCredits = 5,
    } = options;
    const done = new Set(completed);
    if (computerEngineering) addEquivalentCompletions(done);
    const credits = (code) => graph.getCourse(code)?.credits ?? 0;

    const planGenEds = takenGenEds !== null || remainingGenEds !== null;
    const needs = planGenEds ? buildGenEdNeeds({ takenGenEds, remainingGenEds, requirements }) : [];
    const needOf = new Map(needs.map((n) => [n.type, n]));
    const totalCourseCap = maxTotalCourses ?? DEFAULT_MAX_TOTAL_COURSES;
    const totalCreditCap = maxTotalCredits ?? DEFAULT_MAX_TOTAL_CREDITS;

    const plan = quarters.map((quarter) => {
      const timed = includeTimes && graph.hasSectionData && isSectionDataQuarter(quarter);
      const scores = ScheduleCalculator.scoreEligible(graph, done, { desired, fundamental, core });
      if (isOffered) {
        for (const code of scores.keys()) {
          if (!isOffered(code, quarter)) scores.delete(code);
        }
      }
      const { courses } = ScheduleCalculator.bestSchedule(scores, {
        // Explicit totals also limit CSE courses; omitted totals leave the original caps alone.
        maxCourses: Math.min(maxCourses, maxTotalCourses ?? Infinity),
        maxCredits: Math.min(maxCredits, maxTotalCredits ?? Infinity),
        credits,
        conflicts,
        canSchedule: timed ? (codes) => assignSections(graph, codes) !== null : undefined,
        includeZeroScore: false,
      });
      // Mark courses taken in previous quarter as complete
      courses.forEach((c) => done.add(c));
      if (computerEngineering) addEquivalentCompletions(done);
      const cseCredits = courses.reduce((sum, c) => sum + credits(c), 0);
      const result = { quarter, courses, credits: cseCredits };
      if (timed) {
        result.sections = assignSections(graph, courses);
        result.weeklySchedule = buildWeeklySchedule(result.sections);
      }
      return result;
    });
    if (!planGenEds) return plan;

    const language = needOf.get('LANG');
    let languagePlacements = [];
    if (language?.need > 0) {
      const earnedLangCredits = options.earnedLangCredits ?? (
        takenGenEds === null ? LANGUAGE_SEQUENCE_CREDITS - language.need : countGenEdCredits(takenGenEds).get('LANG') ?? 0
      );
      const start = Math.max(0, Math.floor(earnedLangCredits / LANGUAGE_COURSE_CREDITS));
      languagePlacements = planLanguageCredits(
        plan, language.need, start, placeholderCredits, totalCourseCap, totalCreditCap);
    }

    return plan.map((result, index) => {
      const { courses, credits: cseCredits } = result;
      // Reserve room for the language sequence before placing the other gen-ed requirements.
      const placeholders = [];
      let creditsLeft = totalCreditCap - cseCredits;
      let slotsLeft = totalCourseCap - courses.length;
      const languageCredits = languagePlacements[index];
      if (languageCredits > 0) {
        placeholders.push({ type: language.type, label: `${language.label} placeholder`, credits: languageCredits });
        language.need -= languageCredits;
        creditsLeft -= languageCredits;
        slotsLeft -= 1;
      }
      while (slotsLeft > 0) {
        let pick = null;
        for (const n of needs) {
          const size = Math.min(placeholderCredits, n.need);
          if (n.type === 'LANG' || n.need <= 0 || size > creditsLeft) continue;
          // A flexible requirement waits until the types it draws from are all met.
          if (n.waitFor.some((other) => (needOf.get(other)?.need ?? 0) > 0)) continue;
          if (pick === null || n.need > pick.n.need) pick = { n, size };
        }
        if (pick === null) break;
        placeholders.push({ type: pick.n.type, label: `${pick.n.label} placeholder`, credits: pick.size });
        pick.n.need -= pick.size;
        creditsLeft -= pick.size;
        slotsLeft -= 1;
      }

      const placeholderTotal = placeholders.reduce((sum, p) => sum + p.credits, 0);
      return {
        ...result,
        placeholders,
        totalCredits: cseCredits + placeholderTotal,
        totalCourses: courses.length + placeholders.length,
      };
    });
  }
}
