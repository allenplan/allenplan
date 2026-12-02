import {groupSchedule, isImportedDars, parseDesiredCourses, scheduleQuarters} from './schedule.mjs';
import {createPlannerCopy, importId, plannerCopyKey, plannerTabKey} from './planner-tabs.js';
import {generateFromAudit} from './schedule-generation.js';
import {refreshOfferings} from './offerings.js';
import {profileUrl, refreshRatings} from './ratings.js';

const generateButton = document.querySelector('#generate-schedule');
const duplicateButton = document.querySelector('#duplicate-planner');
const generateHint = document.querySelector('#generate-hint');
const auditLabel = document.querySelector('#planner-audit');
const openDarsLink = document.querySelector('#planner-open-dars');
const preferenceFields = document.querySelector('#schedule-preferences');
const preferencesStatus = document.querySelector('#preferences-status');
const courseLimit = document.querySelector('#max-cs-courses');
const desiredCourses = document.querySelector('#desired-courses');
const startQuarter = document.querySelector('#start-quarter');
const startYear = document.querySelector('#start-year');
const PREFERENCES_KEY = 'schedulePreferences';
const AUDIT_KEY = 'plannerAudit';
const SCHEDULE_KEY = 'generatedSchedule';
const WEEKDAY_NAMES = [
  ['M', 'Monday'],
  ['T', 'Tuesday'],
  ['W', 'Wednesday'],
  ['Th', 'Thursday'],
  ['F', 'Friday'],
  ['Sa', 'Saturday'],
  ['Su', 'Sunday'],
];
let plannerBusy = false;
let auditAvailable = false;
let auditLoadFailed = false;
let preferencesReady = false;
let latestSave = 0;
let scheduleGenerated = false;

/** Applies saved drafts and options from a generated schedule. */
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
    const draft = readPreferences();
    window.sessionStorage.setItem(PREFERENCES_KEY, JSON.stringify(draft));
    await chrome.storage.local.set({[PREFERENCES_KEY]: draft});
    if (save === latestSave) preferencesStatus.hidden = true;
  } catch {
    if (save !== latestSave) return;
    preferencesStatus.textContent = 'Unable to save your preferences. Make another edit to retry.';
    preferencesStatus.hidden = false;
  }
}

/** Keeps this tab’s draft across reloads and seeds a new tab from the saved defaults. */
async function restorePreferences(copiedDraft) {
  try {
    const draft = window.sessionStorage.getItem(PREFERENCES_KEY);
    if (copiedDraft) {
      applyPreferences(copiedDraft);
      window.sessionStorage.setItem(PREFERENCES_KEY, JSON.stringify(copiedDraft));
    } else if (draft) {
      applyPreferences(JSON.parse(draft));
    } else {
      const saved = await chrome.storage.local.get(PREFERENCES_KEY);
      applyPreferences(saved[PREFERENCES_KEY] ?? {});
      window.sessionStorage.setItem(PREFERENCES_KEY, JSON.stringify(readPreferences()));
    }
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

/** Clones the root element of a schedule template. */
function cloneTemplate(id) {
  return document.getElementById(id).content.firstElementChild.cloneNode(true);
}

/** Renders assigned lecture and quiz section times for a course card item. */
function createCourseSectionsList(sections) {
  const list = document.createElement('ul');
  list.className = 'course-sections';
  for (const sec of sections) {
    if (!sec || typeof sec !== 'object') continue;
    const item = cloneTemplate('course-section-template');
    if (String(sec.type ?? '').toLowerCase() === 'quiz') item.classList.add('section-quiz');
    item.querySelector('.section-badge').textContent =
        [formatSectionType(sec.type), sec.section].filter(Boolean).join(' ');
    item.querySelector('.section-time').textContent = formatMeetingSummary(sec.meetings);
    const sln = item.querySelector('.section-sln');
    if (sec.sln) {
      sln.textContent = `SLN ${sec.sln}`;
    } else {
      sln.remove();
    }
    list.append(item);
  }
  return list;
}

/** Groups a quarter's assigned meetings by day and sorts each day by time. */
function groupMeetingsByDay(courses) {
  const meetingsByDay = new Map();
  for (const course of courses) {
    if (!Array.isArray(course.sections)) continue;
    for (const sec of course.sections) {
      if (!Array.isArray(sec?.meetings)) continue;
      for (const meeting of sec.meetings) {
        if (!Array.isArray(meeting?.days)) continue;
        const block = {
          code: course.code,
          section: sec.section,
          type: sec.type,
          sln: sec.sln,
          start_time: meeting.start_time ?? '',
          end_time: meeting.end_time ?? '',
        };
        for (const day of meeting.days) {
          const dayMeetings = meetingsByDay.get(day);
          if (dayMeetings) dayMeetings.push(block);
          else meetingsByDay.set(day, [block]);
        }
      }
    }
  }
  for (const meetings of meetingsByDay.values()) {
    meetings.sort((a, b) =>
      String(a.start_time).localeCompare(String(b.start_time)) ||
      String(a.end_time).localeCompare(String(b.end_time)) ||
      String(a.code ?? '').localeCompare(String(b.code ?? '')));
  }
  return meetingsByDay;
}

/** Renders weekly grids and returns the quarters with assigned meeting times. */
function renderWeeklySchedules(groups) {
  const weekly = document.querySelector('#schedule-weekly');
  weekly.replaceChildren();
  const timedQuarters = [];
  for (const {quarter, courses} of groups) {
    const meetingsByDay = groupMeetingsByDay(courses);
    if (meetingsByDay.size === 0) continue;
    const card = cloneTemplate('weekly-schedule-template');
    card.querySelector('h3').textContent = `${quarter} weekly schedule`;
    const grid = card.querySelector('.weekly-grid');
    const hasWeekend = meetingsByDay.has('Sa') || meetingsByDay.has('Su');
    const visibleDays = hasWeekend ? WEEKDAY_NAMES : WEEKDAY_NAMES.slice(0, 5);
    if (hasWeekend) grid.classList.add('weekly-grid-weekend');
    for (const [dayCode, dayName] of visibleDays) {
      const dayColumn = cloneTemplate('weekly-day-template');
      dayColumn.querySelector('h4').textContent = dayName;
      const dayMeetings = meetingsByDay.get(dayCode);
      const list = dayColumn.querySelector('.weekly-list');
      if (!dayMeetings) {
        list.remove();
      } else {
        dayColumn.querySelector('.weekly-empty').remove();
        for (const meeting of dayMeetings) {
          const item = cloneTemplate('weekly-meeting-template');
          if (String(meeting.type).toLowerCase() === 'quiz') item.classList.add('weekly-quiz');
          item.querySelector('.weekly-time').textContent = formatTimeRange(meeting.start_time, meeting.end_time);
          item.querySelector('.weekly-course').textContent = meeting.code || 'Course';
          const sectionLabel = [formatSectionType(meeting.type), meeting.section].filter(Boolean).join(' ');
          item.querySelector('.weekly-meta').textContent = [sectionLabel, meeting.sln ? `SLN ${meeting.sln}` : '']
              .filter(Boolean).join(' · ');
          list.append(item);
        }
      }
      grid.append(dayColumn);
    }
    weekly.append(card);
    timedQuarters.push(quarter);
  }
  weekly.hidden = timedQuarters.length === 0;
  return timedQuarters;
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

/**
 * @param {string} tag
 * @param {string} className
 * @param {string} text
 * @return {!Element}
 */
function textElement(tag, className, text) {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

/**
 * Shows instructors with a link to each one's RateMyProfessors rating.
 * @param {!Element} note The course row's offering element.
 * @param {!Array<string>} names Instructors.
 * @param {!Object<string, !Object>} ratings Ratings by instructor name.
 */
function fillRatedInstructors(note, names, ratings) {
  note.append(textElement('span', 'offering-label', `${names.length === 1 ? 'Instructor' : 'Instructors'}: `));
  names.forEach((name, index) => {
    if (index > 0) note.append(textElement('span', 'offering-separator', ', '));
    note.append(textElement('span', 'instructor-name', name));
    const rating = ratings[name];
    if (!rating) return;
    const link = textElement('a', 'instructor-rating', rating.count === 0 ? 'no ratings yet' :
        `★ ${rating.rating.toFixed(1)} (${rating.count} rating${rating.count === 1 ? '' : 's'})`);
    link.href = profileUrl(rating.rmpId);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.title = `${rating.name || name} on RateMyProfessors`;
    note.append(textElement('span', 'offering-separator', ' '), link);
  });
}

/** Fills a course row with its credits, requirement note, or assigned sections. */
function createCourseRow(course, quarterHasTimes) {
  const item = cloneTemplate('course-row-template');
  item.querySelector('strong').textContent = [course.code, course.title].filter(Boolean).join(' — ') ||
      'Untitled course';
  const explanation = item.querySelector('.gen-ed-explanation');
  if (course.isPlaceholder) {
    item.classList.add('gen-ed-template');
    explanation.textContent = `Gen-ed template (${course.type}). Choose a course that fulfills this requirement.`;
  } else {
    explanation.remove();
  }
  const credits = item.querySelector('.course-credits');
  if (course.credits === '') {
    credits.remove();
  } else {
    credits.textContent = `${course.credits} credits`;
  }
  const note = item.querySelector('.offering');
  const offering = offeringText(course.offering);
  const ratings = course.offering?.ratings;
  if (ratings && course.offering.instructors?.length) {
    fillRatedInstructors(note, course.offering.instructors, ratings);
  } else if (offering) {
    note.textContent = offering;
    if (course.offering.status === 'maybe') note.classList.add('unconfirmed');
  } else {
    note.remove();
  }
  const sections = course.isPlaceholder ? [] : course.sections;
  const hasSections = Array.isArray(sections) && sections.length > 0;
  if (course.isPlaceholder || hasSections || !quarterHasTimes) item.querySelector('.no-times').remove();
  if (hasSections) item.append(createCourseSectionsList(sections));
  return item;
}

/** Renders a generated schedule. */
function renderSchedule({groups, warnings}) {
  document.querySelector('.schedule-results').hidden = false;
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
  const timedQuarters = renderWeeklySchedules(groups);
  document.querySelector('#schedule-status').textContent = courseCount ?
      `${courseCount} course${courseCount === 1 ? '' : 's'} recommended from your degree audit.${templateCount ? ` Includes ${templateCount} gen-ed template${templateCount === 1 ? '' : 's'}.` : ''}${timedQuarters.length ? ` Includes meeting times for ${timedQuarters.join(', ')}.` : ''}` :
      'No courses scheduled. Check your course limit and remaining requirements in the supported catalog.';
  container.replaceChildren();
  for (const {quarter, courses} of groups) {
    const section = cloneTemplate('quarter-card-template');
    section.querySelector('h3').textContent = quarter;
    const list = section.querySelector('ul');
    if (courses.length === 0) {
      list.remove();
    } else {
      section.querySelector('p').remove();
      const quarterHasTimes = courses.some(
          (course) => Array.isArray(course.sections) && course.sections.length > 0);
      for (const course of courses) {
        list.append(createCourseRow(course, quarterHasTimes));
      }
    }
    container.append(section);
  }
  document.querySelector('#ratings-attribution').hidden = !groups.some(({courses}) =>
    courses.some((course) => course.offering?.ratings));
  scheduleGenerated = true;
}

/** Discards a tab-local value, if session storage is available. */
function discardTabValue(key) {
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // The browser can block access to session storage.
  }
}

/** Saves the displayed schedule so it can be restored after a reload. */
function saveSchedule(schedule) {
  try {
    window.sessionStorage.setItem(SCHEDULE_KEY, JSON.stringify(schedule));
  } catch {
    discardTabValue(SCHEDULE_KEY);
    document.querySelector('#schedule-status').textContent += ' This result could not be saved for reload.';
  }
}

/** Restores the result saved in this tab. */
function restoreSchedule(importedAt) {
  let schedule;
  try {
    schedule = JSON.parse(window.sessionStorage.getItem(SCHEDULE_KEY));
    if (!schedule) return;
    const {groups, warnings} = schedule;
    if (!Array.isArray(groups) || !groups.every((group) => group &&
        typeof group.quarter === 'string' && Array.isArray(group.courses)) || !Array.isArray(warnings) ||
        !warnings.every((warning) => typeof warning === 'string')) {
      throw new Error('Invalid schedule');
    }
  } catch {
    discardTabValue(SCHEDULE_KEY);
    document.querySelector('.schedule-results').hidden = false;
    document.querySelector('#schedule-status').textContent =
        'Unable to load this schedule. Use the controls above to generate a new one.';
    return;
  }
  if (schedule.options) applyPreferences(schedule.options);
  if (schedule.auditImportedAt !== importedAt) {
    clearSchedule();
    return;
  }
  renderSchedule(schedule);
}

/** Removes the schedule from the page and tab storage while leaving form values intact. */
function clearSchedule() {
  scheduleGenerated = false;
  document.querySelector('.schedule-results').hidden = true;
  document.querySelector('#schedule-status').textContent = '';
  document.querySelector('#schedule-quarters').replaceChildren();
  const weekly = document.querySelector('#schedule-weekly');
  weekly.hidden = true;
  weekly.replaceChildren();
  document.querySelector('#ratings-attribution').hidden = true;
  const notice = document.querySelector('#schedule-warnings');
  notice.hidden = true;
  notice.replaceChildren();
  discardTabValue(SCHEDULE_KEY);
}

/** Enables planner actions once the audit and draft are ready. */
function updateButtons() {
  generateButton.disabled = plannerBusy || !auditAvailable || !preferencesReady;
  duplicateButton.hidden = !scheduleGenerated;
  duplicateButton.disabled = generateButton.disabled || duplicateButton.hidden;
}

/** Updates the controls and guidance when the audit changes. */
function updateAvailability() {
  updateButtons();
  auditLabel.hidden = !auditAvailable;
  openDarsLink.hidden = auditAvailable || auditLoadFailed;
  generateHint.textContent = auditLoadFailed ?
      'Unable to load your saved audit. Reload this page to try again.' : auditAvailable ?
      '' :
      'Import your DARS degree audit through the AllenPlan popup to generate a schedule.';
}

/** Labels the audit saved in this tab. */
function showAuditLabel(info) {
  const parts = ['DARS audit', info?.major];
  if (info?.importedAt) {
    const importedAt = new Date(info.importedAt);
    if (!Number.isNaN(importedAt.getTime())) {
      const timestamp = importedAt.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
      parts.push(`Imported ${timestamp}`);
    }
  }
  auditLabel.textContent = parts.filter(Boolean).join(' · ');
}

/** Removes the one-time reference after the copy has finished initializing. */
async function finishPlannerCopy(url, key) {
  url.searchParams.delete('copy');
  window.history.replaceState(null, '', url);
  await chrome.storage.session.remove(key);
}

/** Restores the planner and registers its audit for the popup shortcut. */
async function initializePlanner() {
  const url = new URL(window.location.href);
  const copyId = url.searchParams.get('copy');
  const copyKey = copyId && plannerCopyKey(copyId);
  try {
    const copy = copyKey && (await chrome.storage.session.get(copyKey))[copyKey];
    if (copyKey && !copy) throw new Error('Planner copy unavailable');
    const tab = await chrome.tabs.getCurrent();
    const key = plannerTabKey(tab.id);
    const entry = (await chrome.storage.session.get(key))[key];
    let snapshot = copy?.snapshot ?? entry?.snapshot ?? JSON.parse(window.sessionStorage.getItem(AUDIT_KEY));
    // A directly opened planner can start with the current saved audit.
    if (!snapshot && !entry) snapshot = await chrome.storage.local.get(['importedDars', 'importedDarsInfo']);
    if (!isImportedDars(snapshot?.importedDars)) {
      discardTabValue(AUDIT_KEY);
      clearSchedule();
      await chrome.storage.session.set({[key]: {}});
      if (copy) await finishPlannerCopy(url, copyKey);
      return;
    }
    window.sessionStorage.setItem(AUDIT_KEY, JSON.stringify(snapshot));
    auditAvailable = true;
    showAuditLabel(snapshot.importedDarsInfo);
    if (!copy) restoreSchedule(snapshot.importedDarsInfo?.importedAt ?? null);
    await restorePreferences(copy?.draft);

    if (copy) {
      await regenerateSchedule();
      await finishPlannerCopy(url, copyKey);
    }

    const id = importId(snapshot.importedDarsInfo);
    const recordUse = (lastUsed) => chrome.storage.session.set({[key]: {importId: id, lastUsed}});
    const rememberUse = () => recordUse(Date.now());
    window.addEventListener('focus', rememberUse);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') rememberUse();
    });
    // Replace the one-time handoff with just the information the popup needs.
    await recordUse(document.hasFocus() ? Date.now() : entry?.lastUsed ?? 0);
  } catch {
    auditLoadFailed = !auditAvailable;
  } finally {
    if (!preferencesReady) await restorePreferences();
    if (copyKey && auditLoadFailed) {
      generateHint.textContent = 'Unable to load this copy. Try duplicating the original planner again.';
    }
  }
}

/** Generates, displays, and saves a schedule for this tab. */
async function regenerateSchedule() {
  if (generateButton.disabled) return;
  plannerBusy = true;
  updateButtons();
  generateHint.textContent = 'Generating your schedule...';
  let status;
  try {
    const {importedDars, importedDarsInfo} = JSON.parse(window.sessionStorage.getItem(AUDIT_KEY)) ?? {};
    if (!isImportedDars(importedDars)) throw new Error('Reload the planner to load your degree audit.');
    const {desiredCourses: draft, ...limits} = readPreferences();
    const options = {...limits, desired: parseDesiredCourses(draft)};
    const generationOptions = importedDarsInfo?.major ?
        {...options, major: importedDarsInfo.major} : options;
    const {courses, warnings} = await generateFromAudit(importedDars, generationOptions);
    const data = {groups: groupSchedule(courses, undefined, scheduleQuarters(options)), warnings, options,
      auditImportedAt: importedDarsInfo?.importedAt ?? null};
    renderSchedule(data);
    saveSchedule(data);
    status = 'Schedule updated.';
  } catch (error) {
    status = `Unable to generate your schedule: ${error.message || 'Please try again.'}`;
  } finally {
    plannerBusy = false;
    updateAvailability();
    if (status) generateHint.textContent = status;
  }
}

/** Opens a new planner that generates from this audit and preference draft. */
async function duplicatePlanner() {
  if (duplicateButton.disabled) return;
  plannerBusy = true;
  updateButtons();
  try {
    const snapshot = JSON.parse(window.sessionStorage.getItem(AUDIT_KEY));
    await createPlannerCopy(chrome.runtime.getURL('pages/schedule.html'), snapshot, readPreferences());
    if (auditAvailable) generateHint.textContent = 'Planner duplicated.';
  } catch {
    if (auditAvailable) generateHint.textContent = 'Unable to duplicate this planner. Please try again.';
  } finally {
    plannerBusy = false;
    updateButtons();
  }
}

generateButton.addEventListener('click', regenerateSchedule);
duplicateButton.addEventListener('click', duplicatePlanner);
preferenceFields.addEventListener('input', savePreferences);
document.querySelector('#reset-preferences').addEventListener('click', () => {
  preferenceFields.form.reset();
  return savePreferences();
});
initializePlanner();
// Keeps the cached course offerings and instructor ratings current (at most one
// request each a day). This runs in the background and never blocks generating
// a schedule.
refreshOfferings();
refreshRatings();
