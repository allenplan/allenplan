import {groupSchedule, isImportedDars, parseDesiredCourses, scheduleQuarters} from './schedule.mjs';
import {createPlannerCopy, importId, plannerCopyKey, plannerTabKey} from './planner-tabs.js';
import {generateFromAudit} from './schedule-generation.js';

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
const WEEKDAY_ORDER = new Map(WEEKDAY_NAMES.map(([code], index) => [code, index]));
let plannerBusy = false;
let auditAvailable = false;
let auditLoadFailed = false;
let preferencesReady = false;
let latestSave = 0;
let auditChange = 0;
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
  const change = auditChange;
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
    const saved = await chrome.storage.local.get(snapshot || entry ? 'auditDeletionId' :
        ['importedDars', 'importedDarsInfo', 'auditDeletionId']);
    if (change !== auditChange) return;
    // A directly opened planner can start with the current saved audit.
    if (!snapshot && !entry) snapshot = saved;
    // A suspended tab may have missed a deletion followed by another import.
    const deleted = (snapshot?.auditDeletionId ?? null) !== (saved.auditDeletionId ?? null);
    if (deleted || !isImportedDars(snapshot?.importedDars)) {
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
    if (change !== auditChange) return;

    if (copy) {
      await regenerateSchedule();
      await finishPlannerCopy(url, copyKey);
      if (change !== auditChange) return;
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
    if (change !== auditChange) return;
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
  const change = auditChange;
  try {
    const {importedDars, importedDarsInfo} = JSON.parse(window.sessionStorage.getItem(AUDIT_KEY)) ?? {};
    if (!isImportedDars(importedDars)) throw new Error('Reload the planner to load your degree audit.');
    const {desiredCourses: draft, ...limits} = readPreferences();
    const options = {...limits, desired: parseDesiredCourses(draft)};
    const generationOptions = importedDarsInfo?.major ?
        {...options, major: importedDarsInfo.major} : options;
    const {courses, warnings} = await generateFromAudit(importedDars, generationOptions);
    if (change !== auditChange) return;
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
    if (change === auditChange && status) generateHint.textContent = status;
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
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && Object.hasOwn(changes, 'importedDars') &&
      !isImportedDars(changes.importedDars.newValue)) {
    ++auditChange;
    auditAvailable = false;
    auditLoadFailed = false;
    discardTabValue(AUDIT_KEY);
    clearSchedule();
    updateAvailability();
  }
});
initializePlanner();
