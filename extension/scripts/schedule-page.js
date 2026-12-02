import {groupSchedule, isImportedDars, parseDesiredCourses, scheduleQuarters} from './schedule.mjs';
import {generateFromAudit} from './schedule-generation.js';
import {refreshOfferings} from './offerings.js';

const generateButton = document.querySelector('#generate-schedule');
const generateHint = document.querySelector('#generate-hint');
const openDarsLink = document.querySelector('#planner-open-dars');
const preferenceFields = document.querySelector('#schedule-preferences');
const preferencesStatus = document.querySelector('#preferences-status');
const courseLimit = document.querySelector('#max-cs-courses');
const desiredCourses = document.querySelector('#desired-courses');
const startQuarter = document.querySelector('#start-quarter');
const startYear = document.querySelector('#start-year');
const PREFERENCES_KEY = 'schedulePreferences';
const WEEKDAY_NAMES = [
  ['M', 'Monday'],
  ['T', 'Tuesday'],
  ['W', 'Wednesday'],
  ['Th', 'Thursday'],
  ['F', 'Friday'],
  ['Sa', 'Saturday'],
  ['Su', 'Sunday'],
];
const WEEKDAY_ORDER = new Map(WEEKDAY_NAMES.map(([code], index) => [code, index]));
let generating = false;
let auditAvailable = false;
let auditLoadFailed = false;
let preferencesReady = false;
let latestSave = 0;
let auditChange = 0;

/** Applies supported preferences, including the options in older result URLs. */
function applyPreferences(options) {
  if (['Autumn', 'Winter', 'Spring'].includes(options.startQuarter)) {
    startQuarter.value = options.startQuarter;
  }
  if (Number.isInteger(options.startYear) && options.startYear >= 2026 && options.startYear <= 2032) {
    startYear.value = String(options.startYear);
  }
  if (Number.isInteger(options.maxCourses) && options.maxCourses >= 0 && options.maxCourses <= 4) {
    courseLimit.value = String(options.maxCourses);
  }
  if (typeof options.desiredCourses === 'string') {
    desiredCourses.value = options.desiredCourses;
  } else if (Array.isArray(options.desired) && options.desired.every((code) => typeof code === 'string')) {
    desiredCourses.value = options.desired.join(', ');
  }
}

/** Captures the current form, including unfinished course codes. */
function readPreferences() {
  return {
    maxCourses: Number(courseLimit.value),
    startQuarter: startQuarter.value,
    startYear: Number(startYear.value),
    desiredCourses: desiredCourses.value,
  };
}

/** Saves immediately so there is no pending debounce when the planner closes. */
async function savePreferences() {
  const save = ++latestSave;
  try {
    await chrome.storage.local.set({[PREFERENCES_KEY]: readPreferences()});
    if (save === latestSave) preferencesStatus.hidden = true;
  } catch {
    if (save !== latestSave) return;
    preferencesStatus.textContent = 'Unable to save your preferences. Make another edit to retry.';
    preferencesStatus.hidden = false;
  }
}

/** Loads the saved draft over any preferences restored from an older result URL. */
async function restorePreferences() {
  try {
    const saved = await chrome.storage.local.get(PREFERENCES_KEY);
    applyPreferences(saved[PREFERENCES_KEY] ?? {});
  } catch {
    preferencesStatus.textContent = 'Unable to load your saved preferences.';
    preferencesStatus.hidden = false;
  } finally {
    preferencesReady = true;
    preferenceFields.disabled = false;
    updateAvailability();
  }
}

/** Parses a 24-hour HH:MM string into 12-hour clock parts, or returns null. */
function parseClockTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value ?? '').trim());
  if (!match) return null;
  const hour24 = Number(match[1]);
  const minute = match[2];
  if (hour24 < 0 || hour24 > 23 || Number(minute) > 59) return null;
  return {
    hour12: hour24 % 12 || 12,
    minute,
    period: hour24 < 12 ? 'AM' : 'PM',
  };
}

/** Formats a start/end time range into 12-hour clock text. */
function formatTimeRange(startTime, endTime) {
  const start = parseClockTime(startTime);
  const end = parseClockTime(endTime);
  if (!start || !end) {
    return [startTime, endTime].filter(Boolean).join('–') || 'Time TBA';
  }
  if (start.period === end.period) {
    return `${start.hour12}:${start.minute}–${end.hour12}:${end.minute} ${end.period}`;
  }
  return `${start.hour12}:${start.minute} ${start.period}–${end.hour12}:${end.minute} ${end.period}`;
}

/** Formats a section type label such as Lecture or Quiz. */
function formatSectionType(type) {
  const normalized = String(type ?? '').trim().toLowerCase();
  if (normalized === 'lecture') return 'Lecture';
  if (normalized === 'quiz') return 'Quiz';
  return normalized ? normalized[0].toUpperCase() + normalized.slice(1) : 'Section';
}

/** Formats all meeting windows of a section for inline course display. */
function formatMeetingSummary(meetings) {
  if (!Array.isArray(meetings) || meetings.length === 0) return 'Time TBA';
  return meetings.map((meeting) => {
    const days = Array.isArray(meeting?.days) ? meeting.days.join('') : '';
    const range = formatTimeRange(meeting?.start_time, meeting?.end_time);
    return [days, range].filter(Boolean).join(' ');
  }).join(', ');
}

/** Renders assigned lecture and quiz section times for a course card item. */
function createCourseSectionsList(sections) {
  const list = document.createElement('ul');
  list.className = 'course-sections';
  for (const sec of sections) {
    if (!sec || typeof sec !== 'object') continue;
    const item = document.createElement('li');
    if (String(sec.type ?? '').toLowerCase() === 'quiz') item.className = 'section-quiz';
    const badge = document.createElement('span');
    badge.className = 'section-badge';
    badge.textContent = [formatSectionType(sec.type), sec.section].filter(Boolean).join(' ');
    const time = document.createElement('span');
    time.className = 'section-time';
    time.textContent = formatMeetingSummary(sec.meetings);
    item.append(badge, time);
    if (sec.sln) {
      const sln = document.createElement('span');
      sln.className = 'section-sln';
      sln.textContent = `SLN ${sec.sln}`;
      item.append(sln);
    }
    list.append(item);
  }
  return list;
}

/** Collects and sorts all weekly meeting blocks for a quarter. */
function collectWeeklyMeetings(courses, fallbackSchedule = []) {
  const meetings = [];
  for (const course of courses) {
    if (!Array.isArray(course.sections)) continue;
    for (const sec of course.sections) {
      if (!Array.isArray(sec?.meetings)) continue;
      for (const meeting of sec.meetings) {
        if (!Array.isArray(meeting?.days)) continue;
        for (const day of meeting.days) {
          meetings.push({
            day,
            code: course.code,
            section: sec.section ?? '',
            type: sec.type ?? '',
            sln: sec.sln ?? '',
            start_time: meeting.start_time ?? '',
            end_time: meeting.end_time ?? '',
          });
        }
      }
    }
  }
  const source = meetings.length ? meetings :
      (Array.isArray(fallbackSchedule) ? fallbackSchedule : []);
  return [...source].sort((a, b) =>
    (WEEKDAY_ORDER.get(a.day) ?? 99) - (WEEKDAY_ORDER.get(b.day) ?? 99) ||
    String(a.start_time ?? '').localeCompare(String(b.start_time ?? '')) ||
    String(a.end_time ?? '').localeCompare(String(b.end_time ?? '')) ||
    String(a.code ?? '').localeCompare(String(b.code ?? '')));
}

/** Renders weekday schedule grids for quarters with assigned meeting times. */
function renderWeeklySchedules(groups) {
  const weekly = document.querySelector('#schedule-weekly');
  weekly.replaceChildren();
  for (const group of groups) {
    const meetings = collectWeeklyMeetings(group.courses, group.weeklySchedule);
    if (meetings.length === 0) continue;
    const card = document.createElement('section');
    card.className = 'card weekly-schedule-card';
    const heading = document.createElement('h3');
    heading.textContent = `${group.quarter} weekly schedule`;
    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent = 'Assigned lecture and quiz meeting times with no overlaps.';
    const grid = document.createElement('div');
    const hasWeekend = meetings.some((m) => m.day === 'Sa' || m.day === 'Su');
    const visibleDays = hasWeekend ? WEEKDAY_NAMES : WEEKDAY_NAMES.slice(0, 5);
    grid.className = hasWeekend ? 'weekly-grid weekly-grid-weekend' : 'weekly-grid';
    for (const [dayCode, dayName] of visibleDays) {
      const dayColumn = document.createElement('div');
      dayColumn.className = 'weekly-day';
      const dayHeading = document.createElement('h4');
      dayHeading.textContent = dayName;
      dayColumn.append(dayHeading);
      const dayMeetings = meetings.filter((m) => m.day === dayCode);
      if (dayMeetings.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'weekly-empty';
        empty.textContent = 'No scheduled classes';
        dayColumn.append(empty);
      } else {
        const list = document.createElement('ul');
        list.className = 'weekly-list';
        for (const meeting of dayMeetings) {
          const item = document.createElement('li');
          item.className = String(meeting.type).toLowerCase() === 'quiz' ?
              'weekly-item weekly-quiz' : 'weekly-item';
          const time = document.createElement('span');
          time.className = 'weekly-time';
          time.textContent = formatTimeRange(meeting.start_time, meeting.end_time);
          const code = document.createElement('strong');
          code.className = 'weekly-course';
          code.textContent = meeting.code || 'Course';
          const meta = document.createElement('small');
          meta.className = 'weekly-meta';
          const sectionLabel = [formatSectionType(meeting.type), meeting.section].filter(Boolean).join(' ');
          meta.textContent = [sectionLabel, meeting.sln ? `SLN ${meeting.sln}` : '']
              .filter(Boolean).join(' · ');
          item.append(time, code, meta);
          list.append(item);
        }
        dayColumn.append(list);
      }
      grid.append(dayColumn);
    }
    card.append(heading, hint, grid);
    weekly.append(card);
  }
  weekly.hidden = weekly.children.length === 0;
}

/**
 * Describes when and by whom a course is taught, from the CSE teaching schedule.
 * @param {?Object|undefined} offering Course offering for its quarter.
 * @return {string} Display text, or '' when there's nothing to show.
 */
function offeringText(offering) {
  switch (offering?.status) {
    case 'offered': {
      const names = offering.instructors ?? [];
      if (names.length === 0) return 'Offered · instructor TBD';
      return `${names.length === 1 ? 'Instructor' : 'Instructors'}: ${names.join(', ')}`;
    }
    case 'joint':
      return offering.department ? `Offered through ${offering.department}` : 'Offered jointly';
    case 'maybe':
      return 'May be offered (not confirmed)';
    default:
      return '';
  }
}

/** Restores a generated schedule from the URL, or leaves a fresh planner empty. */
function renderSchedule(restoreOptions = false, importedAt = null) {
  if (!window.location.hash) return;
  document.querySelector('.schedule-results').hidden = false;
  let groups;
  let warnings;
  try {
    const data = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
    // Continue to support schedule tabs opened before warnings were introduced.
    groups = Array.isArray(data) ? data : data.groups;
    warnings = Array.isArray(data) ? [] : data.warnings ?? [];
    if (!Array.isArray(groups) || !groups.every((group) => group &&
        typeof group.quarter === 'string' && Array.isArray(group.courses)) || !Array.isArray(warnings) ||
        !warnings.every((warning) => typeof warning === 'string')) {
      throw new Error('Invalid schedule');
    }
    if (restoreOptions && data.options) applyPreferences(data.options);
    if (restoreOptions && (!auditAvailable || (data.auditImportedAt ?? null) !== importedAt)) {
      clearSchedule();
      return;
    }
  } catch {
    document.querySelector('#schedule-status').textContent =
        'Unable to load this schedule. Use the controls above to generate a new one.';
    return;
  }
  const container = document.querySelector('#schedule-quarters');
  const notice = document.querySelector('#schedule-warnings');
  notice.replaceChildren();
  notice.hidden = warnings.length === 0;
  if (warnings.length) {
    const heading = document.createElement('h3');
    heading.textContent = 'Requirements needing attention';
    const list = document.createElement('ul');
    for (const warning of warnings) {
      const item = document.createElement('li');
      item.textContent = warning;
      list.append(item);
    }
    notice.append(heading, list);
  }
  const courseCount = groups.reduce((total, group) => total + group.courses.length, 0);
  const templateCount = groups.reduce((total, group) =>
    total + group.courses.filter((course) => course.isPlaceholder).length, 0);
  const timedQuarters = groups
      .filter((group) => collectWeeklyMeetings(group.courses, group.weeklySchedule).length > 0)
      .map((group) => group.quarter);
  document.querySelector('#schedule-status').textContent = courseCount ?
      `${courseCount} course${courseCount === 1 ? '' : 's'} recommended from your degree audit.${templateCount ? ` Includes ${templateCount} gen-ed template${templateCount === 1 ? '' : 's'}.` : ''}${timedQuarters.length ? ` Includes meeting times for ${timedQuarters.join(', ')}.` : ''}` :
      'No courses scheduled. Check your course limit and remaining requirements in the supported catalog.';
  container.replaceChildren();
  for (const {quarter, courses} of groups) {
    const section = document.createElement('section');
    section.className = 'card quarter';
    const heading = document.createElement('h3');
    heading.textContent = quarter;
    section.append(heading);
    if (courses.length === 0) {
      const empty = document.createElement('p');
      empty.textContent = 'No courses recommended yet.';
      section.append(empty);
    } else {
      const quarterHasTimes = courses.some(
          (course) => Array.isArray(course.sections) && course.sections.length > 0);
      const list = document.createElement('ul');
      for (const course of courses) {
        const item = document.createElement('li');
        if (course.isPlaceholder) item.className = 'gen-ed-template';
        const name = document.createElement('strong');
        name.textContent = [course.code, course.title].filter(Boolean).join(' — ') ||
            'Untitled course';
        item.append(name);
        if (course.isPlaceholder) {
          const explanation = document.createElement('small');
          explanation.textContent = `Gen-ed template (${course.type}). Choose a course that fulfills this requirement.`;
          item.append(explanation);
        }
        if (course.credits !== '') {
          const credits = document.createElement('small');
          credits.textContent = `${course.credits} credits`;
          item.append(credits);
        }
        const offering = offeringText(course.offering);
        if (offering) {
          const note = document.createElement('small');
          note.className = course.offering.status === 'maybe' ? 'offering unconfirmed' : 'offering';
          note.textContent = offering;
          item.append(note);
        }
        if (!course.isPlaceholder) {
          if (Array.isArray(course.sections) && course.sections.length) {
            item.append(createCourseSectionsList(course.sections));
          } else if (quarterHasTimes) {
            const noTimes = document.createElement('small');
            noTimes.className = 'no-times';
            noTimes.textContent = 'Meeting times not available';
            item.append(noTimes);
          }
        }
        list.append(item);
      }
      section.append(list);
    }
    container.append(section);
  }
  renderWeeklySchedules(groups);
}

/** Removes the schedule from the page and URL while leaving form values intact. */
function clearSchedule() {
  document.querySelector('.schedule-results').hidden = true;
  document.querySelector('#schedule-status').textContent = '';
  document.querySelector('#schedule-quarters').replaceChildren();
  const weekly = document.querySelector('#schedule-weekly');
  weekly.hidden = true;
  weekly.replaceChildren();
  const notice = document.querySelector('#schedule-warnings');
  notice.hidden = true;
  notice.replaceChildren();
  if (window.location.hash) window.history.replaceState(null, '', chrome.runtime.getURL('pages/schedule.html'));
}

/** Updates generation controls when the saved audit becomes available or changes. */
function updateAvailability() {
  generateButton.disabled = generating || !auditAvailable || !preferencesReady;
  openDarsLink.hidden = auditAvailable || auditLoadFailed;
  generateHint.textContent = auditLoadFailed ?
      'Unable to load your saved audit. Reload this page to try again.' : auditAvailable ?
      'Your imported audit is ready.' :
      'Import your DARS degree audit through the AllenPlan popup to generate a schedule.';
}

/** Reads the current audit without relying on an open popup. */
async function restoreAuditAvailability() {
  const change = auditChange;
  try {
    const {importedDars, importedDarsInfo} = await chrome.storage.local.get(['importedDars', 'importedDarsInfo']);
    if (change !== auditChange) return;
    auditAvailable = isImportedDars(importedDars);
    if (auditAvailable) renderSchedule(true, importedDarsInfo?.importedAt ?? null);
    else clearSchedule();
    updateAvailability();
  } catch {
    if (change !== auditChange) return;
    auditAvailable = false;
    auditLoadFailed = true;
    updateAvailability();
  }
}

/** Generates in this tab and updates its URL so refreshing preserves the result. */
async function regenerateSchedule() {
  if (generating || !preferencesReady) return;
  generating = true;
  generateButton.disabled = true;
  generateHint.textContent = 'Generating your schedule...';
  let status;
  const change = auditChange;
  try {
    const {importedDars, importedDarsInfo} = await chrome.storage.local.get(['importedDars', 'importedDarsInfo']);
    if (change !== auditChange) return;
    auditAvailable = isImportedDars(importedDars);
    if (!auditAvailable) throw new Error('Import your DARS audit through the AllenPlan popup first.');
    const {desiredCourses: draft, ...limits} = readPreferences();
    const options = {...limits, desired: parseDesiredCourses(draft)};
    const generationOptions = importedDarsInfo?.major ?
        {...options, major: importedDarsInfo.major} : options;
    const {courses, warnings} = await generateFromAudit(importedDars, generationOptions);
    if (change !== auditChange) return;
    const data = {groups: groupSchedule(courses, undefined, scheduleQuarters(options)), warnings, options,
      auditImportedAt: importedDarsInfo?.importedAt ?? null};
    console.log('Generated schedule:', data);
    window.history.replaceState(null, '', `#${encodeURIComponent(JSON.stringify(data))}`);
    renderSchedule();
    status = 'Schedule updated.';
  } catch (error) {
    status = `Unable to generate your schedule: ${error.message || 'Please try again.'}`;
  } finally {
    generating = false;
    updateAvailability();
    if (change === auditChange && status) generateHint.textContent = status;
  }
}

generateButton.addEventListener('click', regenerateSchedule);
preferenceFields.addEventListener('input', savePreferences);
document.querySelector('#reset-preferences').addEventListener('click', () => {
  preferenceFields.form.reset();
  return savePreferences();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (Object.hasOwn(changes, 'importedDars') || Object.hasOwn(changes, 'importedDarsInfo'))) {
    auditChange++;
    clearSchedule();
    auditLoadFailed = false;
    if (Object.hasOwn(changes, 'importedDars')) auditAvailable = isImportedDars(changes.importedDars.newValue);
    else restoreAuditAvailability();
    updateAvailability();
  }
});
restoreAuditAvailability().then(restorePreferences);
// Keeps the cached course offerings current (at most one request a day). This
// runs in the background and never blocks generating a schedule.
refreshOfferings();
