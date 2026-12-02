import {CourseGraph} from './course-graph.js';
import {
  ScheduleCalculator, addEquivalentCompletions, isLanguageType, isSectionDataQuarter, splitGenEdRequirements,
} from './schedule-calculator.js';
import {courseCode, resolveRequirements} from './requirement-resolver.js';
import {OfferingIndex, parseQuarter} from './offering-index.js';
import {cleanRating} from './ratings.js';

const QUARTERS = ['Autumn', 'Winter', 'Spring'];

/**
 * Returns whether a saved degree major name refers to Computer Engineering.
 * @param {string=} major Major label stored with an imported audit.
 * @return {boolean} Whether CE rules and catalogs apply.
 */
export function isCeMajor(major) {
  const normalized = String(major ?? '').trim().toLowerCase();
  return normalized === 'computer engineering' || normalized === 'ce';
}

/**
 * Returns whether a saved degree major name refers to Computer Science: Data Science.
 * @param {string=} major Major label stored with an imported audit.
 * @return {boolean} Whether Data Science catalogs apply.
 */
export function isDsMajor(major) {
  const normalized = String(major ?? '').trim().toLowerCase().replace(/\s*:\s*/g, ': ');
  return normalized === 'computer science: data science' || normalized === 'ds' ||
      normalized === 'data science';
}

/**
 * Returns three consecutive academic quarters, skipping summer.
 * @param {{startQuarter?: string, startYear?: number}=} options Starting term.
 * @return {!Array<string>} Ordered quarter labels, including years when supplied.
 */
export function scheduleQuarters(options = {}) {
  if (options.startQuarter === undefined && options.startYear === undefined) return [...QUARTERS];
  const {startQuarter = 'Autumn', startYear = 2026} = options;
  const start = QUARTERS.indexOf(startQuarter);
  if (start < 0 || !Number.isInteger(startYear) || startYear < 2026 || startYear > 2032) {
    throw new Error('Choose Autumn, Winter, or Spring and a start year from 2026 to 2032.');
  }
  let year = startYear;
  return Array.from({length: 3}, (_, offset) => {
    const index = (start + offset) % QUARTERS.length;
    if (offset > 0 && index === 1) year++;
    return `${QUARTERS[index]} ${year}`;
  });
}

/**
 * Parses comma-, semicolon-, or newline-separated course codes.
 * @param {string} text User-entered course list.
 * @return {!Array<string>} Unique normalized course codes.
 */
export function parseDesiredCourses(text) {
  const codes = text.split(/[,;\n]+/).map((entry) => entry.trim()).filter(Boolean)
      .map((entry) => {
        const match = /^([A-Z&]+(?:\s+[A-Z&]+)*)\s*(\d{3})$/i.exec(entry);
        if (!match) {
          throw new Error(`Invalid course "${entry}". Use course codes like CSE 421, separated by commas or new lines.`);
        }
        return `${match[1].replace(/\s+/g, ' ').toUpperCase()} ${match[2]}`;
      });
  return [...new Set(codes)];
}

/**
 * Checks the [finishedCourses, requiredCourses] result from retrieveDARS.
 * @param {*} audit The saved audit.
 * @return {boolean} Whether it contains two valid course lists.
 */
export function isImportedDars(audit) {
  return Array.isArray(audit) && audit.length === 2 &&
      audit.every((courses) => Array.isArray(courses) &&
        courses.every((course) => courseCode(course) !== ''));
}

/**
 * Plans courses from an audit and adapts them for the schedule display.
 * @param {!Array<!Array<string|!Object>>} audit Finished and required courses.
 * @param {!Array<!Object>} catalog Bundled course catalog with prerequisites.
 * @param {!Array<!Object>=} coreCatalog Bundled core-course choices.
 * @param {{maxCourses?: number, desired?: !Array<string>, startQuarter?: string, startYear?: number}=} options Preferences.
 * @return {!Array<!Object>} Recommended courses with quarter, title and credits.
 */
export function scheduleFromDars(audit, catalog, coreCatalog = [], options = {}) {
  return planDarsSchedule(audit, catalog, coreCatalog, options).courses;
}

/**
 * Resolves requirements and returns a plan with any unresolved goals explained.
 * @param {!Array<!Array<string|!Object>>} audit Finished and required courses.
 * @param {!Array<!Object>} catalog Course catalog.
 * @param {!Array<!Object>=} coreCatalog Allowed core-course choices.
 * @param {{maxCourses?: number, desired?: !Array<string>, startQuarter?: string, startYear?: number,
 *     offerings?: ?Object}=} options Preferences. `offerings` is the CSE teaching-schedule data
 *     (see offerings.js). When given, courses are only placed in quarters they're offered, and
 *     each course gets an `offering` for display. When omitted, nothing is restricted.
 * @return {{courses: !Array<!Object>, warnings: !Array<string>}} Plan and limits.
 */
export function planDarsSchedule(audit, catalog, coreCatalog = [], options = {}) {
  if (!isImportedDars(audit)) {
    throw new Error('Import a valid degree audit before generating a schedule.');
  }
  const [finished, required] = audit;
  const quarters = scheduleQuarters(options);
  const {maxCourses = 3, desired: requested = [], fundamentalCatalog = []} = options;
  const computerEngineering = Boolean(options.computerEngineering) || isCeMajor(options.major);
  if (!Number.isInteger(maxCourses) || maxCourses < 0 || maxCourses > 4) {
    throw new Error('Choose a maximum of 0 to 4 CS classes per quarter.');
  }
  const graph = CourseGraph.fromCatalog(catalog);
  const entries = new Map(catalog.map((entry) => [entry.code, entry]));
  const completed = new Set(finished.map(courseCode));
  if (computerEngineering) addEquivalentCompletions(completed);
  let earnedLangCredits;
  for (const course of finished) {
    if (![course?.courseType].flat().some(isLanguageType)) continue;
    const credits = Number(course.credits);
    if (Number.isFinite(credits) && credits >= 0) {
      earnedLangCredits = (earnedLangCredits ?? 0) + credits;
    }
  }
  const offerings = new OfferingIndex(options.offerings);
  // Real sections from the UW time schedule (Winter 2027) prove a course is offered, even when the
  // teaching schedule doesn't list it (e.g. CSE 472). Otherwise the teaching schedule decides.
  const isOffered = (code, quarter) => (graph.hasSectionData && isSectionDataQuarter(quarter) &&
      graph.getSectionOptions(code).length > 0) || offerings.isOffered(code, quarter);
  const offeredDuringPlan = (code) => quarters.some((quarter) => isOffered(code, quarter));
  const {resolverRequirements, genEds, warnings: genEdWarnings} =
      splitGenEdRequirements(required, earnedLangCredits);
  const {desired, warnings} = resolveRequirements(
      resolverRequirements, completed, graph, catalog, coreCatalog, {isOffered: offeredDuringPlan});
  warnings.push(...genEdWarnings);
  warnings.push(...unpublishedQuarterWarnings(quarters, offerings));
  for (const code of parseDesiredCourses(requested.join(','))) {
    if (completed.has(code) || desired.includes(code)) continue;
    if (graph.getCourse(code)?.schedulable) {
      desired.push(code);
    } else {
      warnings.push(`${code}: this desired course is not supported by the planning catalog.`);
    }
  }
  const wanted = new Set(desired);
  for (const target of desired) {
    graph.requiredFor(target, completed).courses.forEach((code) => wanted.add(code));
  }
  const fundamental = new Set(
      fundamentalCatalog.map(courseCode).filter((code) => wanted.has(code)));
  const core = new Set(
      coreCatalog.map(courseCode).filter((code) => wanted.has(code)));
  const plan = ScheduleCalculator.planQuarters(
      graph, completed, quarters, {
        desired,
        fundamental,
        core,
        computerEngineering,
        csCore: !computerEngineering && options.major === 'Computer Science',
        maxCourses,
        maxCredits: 18,
        remainingGenEds: genEds,
        earnedLangCredits,
        isOffered,
      });
  const courses = plan.flatMap(({quarter, courses, placeholders = [], sections}) => {
    const sectionsByCode = new Map((sections ?? []).map((entry) => [entry.code, entry]));
    return [
      ...courses.map((code) => {
        const assignedSections = formatAssignedSections(sectionsByCode.get(code));
        const offering = offerings.get(code, quarter);
        return {
          quarter,
          code,
          title: entries.get(code)?.title ?? '',
          credits: graph.getCourse(code).credits,
          ...(assignedSections.length ? {sections: assignedSections} : {}),
          ...(offering ? {offering} : {}),
        };
      }),
      ...placeholders.map(({type, label, credits}) => ({
        quarter, code: '', title: label, credits, type, isPlaceholder: true,
      })),
    ];
  });
  const remaining = new Map();
  for (const row of genEds) {
    const type = row.courseType.join('/');
    remaining.set(type, (remaining.get(type) ?? 0) + row.credits);
  }
  for (const course of courses.filter((course) => course.isPlaceholder)) {
    remaining.set(course.type, remaining.get(course.type) - course.credits);
  }
  for (const [type, credits] of remaining) {
    if (credits > 0) warnings.push(`${type}: ${credits} gen-ed credits could not fit into the three-quarter plan.`);
  }
  const scheduled = new Set(courses.map((course) => course.code));
  for (const code of desired) {
    if (scheduled.has(code)) continue;
    if (!offeredDuringPlan(code)) {
      warnings.push(`${code}: not offered in ${listQuarters(quarters)} according to the ` +
          `${offerings.year} CSE teaching schedule.`);
    } else {
      warnings.push(`${code}: could not fit this goal into the three-quarter plan with its prerequisites.`);
    }
  }
  return {courses, warnings};
}

/**
 * Normalizes section meeting times for storage and display.
 * @param {!Array<!Object>} sections Raw section objects.
 * @return {!Array<!Object>} Normalized sections with days and time strings.
 */
function normalizeSections(sections) {
  return sections.filter(Boolean).map(({section, type, sln, meetings = []}) => ({
    section: String(section ?? '').trim(),
    type: String(type ?? '').trim(),
    ...(sln ? {sln: String(sln).trim()} : {}),
    meetings: Array.isArray(meetings) ? meetings.filter(Boolean).map(
        ({days = [], start_time: startTime = '', end_time: endTime = ''}) => ({
          days: Array.isArray(days) ? days.map((day) => String(day).trim()).filter(Boolean) : [],
          start_time: String(startTime ?? '').trim(),
          end_time: String(endTime ?? '').trim(),
        })) : [],
  }));
}

/**
 * Extracts display-ready lecture and quiz section times from a planned assignment.
 * @param {?{lecture?: !Object, quiz?: ?Object}} assigned Section assignment for one course.
 * @return {!Array<!Object>} Normalized section entries with meeting times.
 */
function formatAssignedSections(assigned) {
  if (!assigned) return [];
  return normalizeSections([assigned.lecture, assigned.quiz].filter(Boolean));
}

/**
 * @param {!Array<string>} quarters
 * @return {string} e.g. 'Autumn 2026, Winter 2027 or Spring 2027'.
 */
function listQuarters(quarters) {
  return quarters.length > 1 ?
      `${quarters.slice(0, -1).join(', ')} or ${quarters.at(-1)}` : quarters.join('');
}

/**
 * Explains quarters whose teaching schedule isn't published yet, so courses
 * there weren't checked against it.
 * @param {!Array<string>} quarters
 * @param {!OfferingIndex} offerings
 * @return {!Array<string>}
 */
function unpublishedQuarterWarnings(quarters, offerings) {
  if (offerings.year === null) return [];
  const byYear = new Map();
  for (const quarter of quarters.filter((q) => !offerings.covers(q))) {
    const year = parseQuarter(quarter)?.academicYear ?? 'that year';
    if (!byYear.has(year)) byYear.set(year, []);
    byYear.get(year).push(quarter);
  }
  return [...byYear].map(([year, list]) => `${list.join(', ')}: the ${year} CSE teaching schedule ` +
      `isn't published yet, so ${list.length === 1 ? 'this quarter wasn\'t' : 'these quarters weren\'t'} ` +
      'checked for course availability.');
}

/**
 * Keeps only the offering fields the results page displays (results are also
 * restored from the URL, so fields can't be trusted).
 * @param {*} offering
 * @return {?Object}
 */
function displayOffering(offering) {
  switch (offering?.status) {
    case 'offered': {
      const instructors = Array.isArray(offering.instructors) ?
        offering.instructors.filter((name) => typeof name === 'string' && name.trim())
            .map((name) => name.trim()) : [];
      const ratings = {};
      for (const name of instructors) {
        const rating = offering.ratings && Object.hasOwn(offering.ratings, name) ?
          cleanRating(offering.ratings[name]) : null;
        if (rating) ratings[name] = rating;
      }
      return {
        status: 'offered',
        instructors,
        ...(Object.keys(ratings).length ? {ratings} : {}),
      };
    }
    case 'joint':
      return {status: 'joint', department: String(offering.department ?? '').trim()};
    case 'maybe':
      return {status: 'maybe'};
    default:
      return null;
  }
}

/**
 * Temporary mapping; replace or pass an adapter when the class API is defined.
 * @param {!Object} course A class instance; no serialization is required.
 * @return {!Object} Display fields: quarter, code, title, credits, and optional sections.
 */
export function adaptCourse(course) {
  return {
    quarter: course.quarter,
    code: course.code,
    title: course.title ?? course.name,
    credits: course.credits,
    ...(course.isPlaceholder ? {isPlaceholder: true, type: course.type} : {}),
    ...(Array.isArray(course.sections) && course.sections.length ? {sections: course.sections} : {}),
    ...(course.offering ? {offering: course.offering} : {}),
  };
}

/**
 * Groups classes without mutating them or guessing unspecified quarters.
 * Adapters can read properties or call methods on future class instances.
 * @param {!Array<!Object>} classes Recommended classes.
 * @param {function(!Object): !Object=} adapter Maps each class to display fields.
 * @param {!Array<string>=} quarters Ordered quarter labels, including empty quarters.
 * @return {!Array<!Object>} Ordered quarter groups with normalized display text.
 */
export function groupSchedule(classes, adapter = adaptCourse, quarters = QUARTERS) {
  const groups = quarters.map((quarter) => ({quarter, courses: []}));
  const unassigned = {quarter: 'Quarter to be assigned', courses: []};
  for (const course of classes) {
    const display = adapter(course);
    const quarter = String(display.quarter ?? '').trim().toLowerCase();
    const group = groups.find((entry) =>
      entry.quarter.toLowerCase() === quarter) ?? unassigned;
    const sections = Array.isArray(display.sections) ? normalizeSections(display.sections) : [];
    const offering = displayOffering(display.offering);
    group.courses.push({
      code: String(display.code ?? '').trim(),
      title: String(display.title ?? '').trim(),
      credits: String(display.credits ?? '').trim(),
      ...(display.isPlaceholder ? {
        isPlaceholder: true, type: String(display.type ?? '').trim(),
      } : {}),
      ...(sections.length ? {sections} : {}),
      ...(offering ? {offering} : {}),
    });
  }
  return unassigned.courses.length ? [...groups, unassigned] : groups;
}
