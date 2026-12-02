import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

let plannerInstance = 0;
const scheduleKey = 'generatedSchedule';
const auditKey = 'plannerAudit';
const plannerHtml = await fs.readFile(new URL('../extension/pages/schedule.html', import.meta.url), 'utf8');
const templateMarkup = new Map([...plannerHtml.matchAll(/<template id="([^"]+)">([\s\S]*?)<\/template>/g)]
    .map(([, id, markup]) => [id, markup]));

function node(tagName = '', className = '') {
  const element = {
    tagName, className, children: [], listeners: {}, value: '', hidden: false, textContent: '',
    append(...children) {
      this.children.push(...children);
      for (const child of children) child.parentElement = this;
    },
    replaceChildren(...children) {
      this.children = [];
      this.append(...children);
    },
    remove() {
      const siblings = this.parentElement.children;
      siblings.splice(siblings.indexOf(this), 1);
    },
    querySelector(selector) {
      for (const child of this.children) {
        const matches = selector.startsWith('.') ?
          child.className.split(' ').includes(selector.slice(1)) : child.tagName === selector;
        if (matches) return child;
        const descendant = child.querySelector(selector);
        if (descendant) return descendant;
      }
      return null;
    },
    addEventListener(name, handler) { this.listeners[name] = handler; },
  };
  element.classList = {add: (name) => { element.className = [element.className, name].filter(Boolean).join(' '); }};
  return element;
}

/** Builds a test instance from the planner's templates, which contain paired tags, classes, and plain text. */
function readTemplate(markup) {
  const root = node();
  const parents = [root];
  for (const [, close, tag, className, text] of markup.matchAll(/<(\/?)([a-z0-9]+)(?: class="([^"]+)")?>|([^<>]+)/g)) {
    const parent = parents.at(-1);
    if (close) {
      assert.equal(parents.pop().tagName, tag);
    } else if (tag) {
      const child = node(tag, className);
      parent.append(child);
      parents.push(child);
    } else {
      parent.textContent += text.trim();
    }
  }
  assert.equal(parents.length, 1);
  assert.equal(root.children.length, 1);
  return root.children[0];
}

function savedSchedule() {
  return JSON.parse(window.sessionStorage.getItem(scheduleKey));
}

/** Opens the planner with a saved audit and an optional previously generated result. */
async function loadPlanner(t, initial, storage = {}, {
  session = new Map(), entries = {}, tabId = 42, path = 'pages/schedule.html',
} = {}) {
  const originals = new Map(['document', 'window', 'chrome', 'fetch'].map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) {
      const entry = node();
      entry.value = ({'#start-quarter': 'Autumn', '#start-year': '2026', '#max-cs-courses': '3'})[selector] ?? '';
      entry.hidden = selector === '.schedule-results' || selector === '#schedule-warnings';
      elements.set(selector, entry);
    }
    return elements.get(selector);
  };
  const listeners = {};
  globalThis.document = {
    querySelector: element, createElement: node, hasFocus: () => true,
    getElementById: (id) => templateMarkup.has(id) ?
      {content: {firstElementChild: {cloneNode: () => readTemplate(templateMarkup.get(id))}}} : null,
    addEventListener: (name, cb) => { listeners[name] = cb; },
  };
  if (initial) session.set(scheduleKey, JSON.stringify({warnings: [], auditImportedAt: null, ...initial}));
  globalThis.window = {
    addEventListener: (name, cb) => { listeners[name] = cb; },
    location: new URL(path, 'chrome-extension://test/'),
    history: {replaceState(_state, _title, url) { window.location = new URL(url); }},
    sessionStorage: {
      getItem: (key) => session.get(key) ?? null,
      setItem: (key, value) => { session.set(key, value); },
      removeItem: (key) => { session.delete(key); },
    },
  };
  if (!Object.hasOwn(storage, 'importedDars')) storage.importedDars = [[], []];
  let onStorageChange;
  globalThis.chrome = {
    runtime: {getURL: (path) => path},
    tabs: {getCurrent: async () => ({id: tabId})},
    storage: {
      session: {
        get: async (key) => ({[key]: entries[key]}),
        set: async (values) => Object.assign(entries, values),
        remove: async (key) => { delete entries[key]; },
      },
      local: {
        get: async (keys) => Object.fromEntries([keys].flat().map((key) => [key, storage[key]])),
        set: async (values) => { Object.assign(storage, values); },
      },
      onChanged: {addListener: (handler) => { onStorageChange = handler; }},
    },
  };
  const requests = [];
  globalThis.fetch = async (url) => {
    requests.push(url);
    // Background offerings refresh: pretend the Worker is unreachable.
    if (url.startsWith('https://')) return new Response(null, {status: 503});
    return {ok: true, json: async () => [{
      code: 'CSE 401', title: 'Compilers', credits_min: 4, credits_max: 4,
      prerequisite_courses: [],
    }]};
  };
  t.mock.method(console, 'warn', () => {});
  await import(`../extension/scripts/schedule-page.js?test=${plannerInstance++}`);
  await new Promise((resolve) => setImmediate(resolve));
  return {
    element, listeners, requests,
    setAudit(value, info) {
      const oldAudit = storage.importedDars;
      const oldInfo = storage.importedDarsInfo;
      storage.importedDars = value;
      storage.importedDarsInfo = info;
      return onStorageChange?.({
        importedDars: {oldValue: oldAudit, newValue: value},
        importedDarsInfo: {oldValue: oldInfo, newValue: info},
      }, 'local');
    },
  };
}

test('planner restores ungenerated preferences independently of the audit and generated result', async (t) => {
  const storage = {};
  const draft = 'CSE 401,\nCSE ';
  await t.test('edit before generating', async (t) => {
    const {element, setAudit} = await loadPlanner(t, undefined, storage);
    for (const [selector, value] of [
      ['#max-cs-courses', '0'], ['#start-quarter', 'Spring'], ['#start-year', '2029'],
      ['#desired-courses', draft],
    ]) {
      element(selector).value = value;
      await element('#schedule-preferences').listeners.input();
    }
    assert.equal(savedSchedule(), null);
    await setAudit(undefined);
    assert.deepEqual(storage.schedulePreferences, {
      maxCourses: 0, startQuarter: 'Spring', startYear: 2029, desiredCourses: draft,
    });
  });
  await t.test('reopen over an older result', async (t) => {
    const {element} = await loadPlanner(t, {
      groups: [{quarter: 'Autumn', courses: []}],
      options: {maxCourses: 3, desired: ['CSE 401'], startQuarter: 'Autumn', startYear: 2028},
    }, storage);
    assert.equal(element('#max-cs-courses').value, '0');
    assert.equal(element('#start-quarter').value, 'Spring');
    assert.equal(element('#start-year').value, '2029');
    assert.equal(element('#desired-courses').value, draft);
  });
});

test('the planner saves the opening audit and generates from the tab copy', async (t) => {
  const info = {major: 'Computer Engineering', importedAt: '2026-11-24T12:00:00.000Z'};
  const {element} = await loadPlanner(t, undefined, {importedDarsInfo: info});
  const timestamp = new Date(info.importedAt).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
  assert.equal(element('#planner-audit').hidden, false);
  assert.equal(element('#planner-audit').textContent, `DARS audit · Computer Engineering · Imported ${timestamp}`);
  assert.equal(element('#duplicate-planner').hidden, true);
  assert.deepEqual(JSON.parse(window.sessionStorage.getItem(auditKey)), {
    importedDars: [[], []], importedDarsInfo: info,
  });

  const get = t.mock.method(chrome.storage.local, 'get', async () => ({
    importedDars: [['CSE 401'], []],
    importedDarsInfo: {major: 'Computer Science', importedAt: '2026-11-25T12:00:00.000Z'},
  }));
  const fetch = t.mock.method(globalThis, 'fetch');
  element('#desired-courses').value = 'CSE 401';
  await element('#generate-schedule').listeners.click();
  // Generation reads only the cached offerings and ratings, never the saved audit.
  assert.ok(get.mock.calls.every(({arguments: [key]}) => ['offerings', 'instructorRatings'].includes(key)));
  assert.ok(fetch.mock.calls.some(({arguments: [path]}) => path === 'data/uw_ce_core_courses.json'));
  assert.equal(savedSchedule().groups[0].courses[0].code, 'CSE 401');
  assert.equal(savedSchedule().auditImportedAt, info.importedAt);
});

test('a slow-opening planner gets its own import after another audit has been saved', async (t) => {
  const snapshot = {importedDars: [[], ['CSE 421']], importedDarsInfo: {id: 'first'}};
  const entries = {'plannerTab:42': {importId: 'first', snapshot}};
  const {listeners} = await loadPlanner(t, undefined, {importedDarsInfo: {id: 'second'}}, {entries});
  assert.deepEqual(JSON.parse(window.sessionStorage.getItem(auditKey)), snapshot);
  assert.equal(entries['plannerTab:42'].snapshot, undefined);
  entries['plannerTab:42'].lastUsed = 0;
  await listeners.focus();
  assert.equal(entries['plannerTab:42'].importId, 'first');
  assert.ok(entries['plannerTab:42'].lastUsed > 0);
});

test('a duplicate can edit its own draft and a refreshed original keeps its audit, draft and result', async (t) => {
  const session = new Map();
  const entries = {};
  let copyPath;
  const storage = {importedDarsInfo: {id: 'first', major: 'Computer Engineering', importedAt: 'first'}};
  await t.test('original', async (t) => {
    const {element, setAudit} = await loadPlanner(t, undefined, storage, {session, entries});
    element('#desired-courses').value = 'CSE 401';
    await element('#schedule-preferences').listeners.input();
    await element('#generate-schedule').listeners.click();
    await setAudit([[], ['CSE 421']], {id: 'second', major: 'Computer Science', importedAt: 'second'});
    assert.equal(element('.schedule-results').hidden, false);
    assert.equal(element('#planner-audit').textContent, 'DARS audit · Computer Engineering');
    assert.equal(savedSchedule().auditImportedAt, 'first');
    element('#start-year').value = '2029';
    await element('#schedule-preferences').listeners.input();
    await setAudit(undefined);
    chrome.tabs.create = t.mock.fn(async ({url}) => {
      copyPath = url;
      return {id: 43};
    });
    const duplicate = element('#duplicate-planner');
    assert.equal(duplicate.hidden, false);
    await Promise.all([duplicate.listeners.click(), duplicate.listeners.click()]);
    assert.equal(chrome.tabs.create.mock.callCount(), 1);
    const url = new URL(copyPath, 'chrome-extension://test/');
    assert.equal(url.pathname, '/pages/schedule.html');
    const pendingCopy = entries['plannerCopy:' + url.searchParams.get('copy')];
    assert.deepEqual(pendingCopy, {
      snapshot: JSON.parse(session.get(auditKey)),
      draft: {startQuarter: 'Autumn', startYear: 2029, maxCourses: 3, desiredCourses: 'CSE 401'},
    });
  });
  const duplicateSession = new Map();
  await t.test('the copy generates automatically with an empty session and a different tab ID', async (t) => {
    storage.schedulePreferences.desiredCourses = 'CSE 421';
    const {element} = await loadPlanner(t, undefined, storage, {
      session: duplicateSession, entries, tabId: 44, path: copyPath,
    });
    assert.equal(element('#desired-courses').value, 'CSE 401');
    assert.equal(element('.schedule-results').hidden, false);
    assert.equal(element('#duplicate-planner').hidden, false);
    assert.equal(element('#planner-audit').textContent, 'DARS audit · Computer Engineering');
    assert.equal(savedSchedule().auditImportedAt, 'first');
    assert.deepEqual(savedSchedule().options.desired, ['CSE 401']);
    assert.equal(savedSchedule().groups[0].quarter, 'Autumn 2029');
    assert.equal(window.location.search, '');
    assert.ok(!Object.keys(entries).some((key) => key.startsWith('plannerCopy:')));
    element('#desired-courses').value = '';
    await element('#schedule-preferences').listeners.input();
    await element('#generate-schedule').listeners.click();
    assert.equal(storage.schedulePreferences.desiredCourses, '');
  });
  await t.test('reload the copy from the result generated on its first load', async (t) => {
    const {element} = await loadPlanner(t, undefined, storage, {session: duplicateSession, entries, tabId: 44});
    assert.equal(element('#desired-courses').value, '');
    assert.equal(element('.schedule-results').hidden, false);
  });
  await t.test('reload original', async (t) => {
    const {element} = await loadPlanner(t, undefined, storage, {session});
    assert.equal(element('#start-year').value, '2029');
    assert.equal(savedSchedule().auditImportedAt, 'first');
    assert.equal(savedSchedule().groups[0].quarter, 'Autumn 2026');
    assert.equal(JSON.parse(window.sessionStorage.getItem(auditKey)).importedDarsInfo.id, 'first');
  });
  await t.test('a fresh planner opens without an audit after deletion', async (t) => {
    const {element} = await loadPlanner(t, undefined, storage, {tabId: 45, entries});
    assert.equal(element('#generate-schedule').disabled, true);
    assert.equal(element('#planner-open-dars').hidden, false);
    assert.equal(savedSchedule(), null);
    assert.equal(window.sessionStorage.getItem(auditKey), null);
  });
});

test('duplication can be retried and is hidden until a schedule exists', async (t) => {
  const entries = {};
  const {element} = await loadPlanner(t, undefined, {}, {entries});
  const duplicate = element('#duplicate-planner');
  chrome.tabs.create = t.mock.fn(async () => { throw new Error('Tab unavailable'); });
  assert.equal(duplicate.hidden, true);
  await duplicate.listeners.click();
  assert.equal(chrome.tabs.create.mock.callCount(), 0);
  await element('#generate-schedule').listeners.click();
  assert.equal(duplicate.hidden, false);
  await duplicate.listeners.click();
  assert.match(element('#generate-hint').textContent, /Unable to duplicate/);
  assert.ok(!Object.keys(entries).some((key) => key.startsWith('plannerCopy:')));
  assert.equal(duplicate.disabled, false);
  chrome.tabs.create.mock.mockImplementation(async () => ({id: 43}));
  await duplicate.listeners.click();
  assert.match(element('#generate-hint').textContent, /Planner duplicated/);
  assert.equal(chrome.tabs.create.mock.callCount(), 2);
});

test('a copy with an invalid preference draft can generate after the draft is corrected', async (t) => {
  const entries = {
    'plannerCopy:pending': {
      snapshot: {importedDars: [[], []]},
      draft: {desiredCourses: 'CSE '},
    },
  };
  const {element} = await loadPlanner(t, undefined, {}, {entries, path: 'pages/schedule.html?copy=pending'});
  assert.equal(element('#desired-courses').value, 'CSE ');
  assert.match(element('#generate-hint').textContent, /Invalid course/);
  assert.equal(element('.schedule-results').hidden, true);
  element('#desired-courses').value = 'CSE 401';
  await element('#schedule-preferences').listeners.input();
  await element('#generate-schedule').listeners.click();
  assert.equal(element('.schedule-results').hidden, false);
});

test('an unavailable copy reports the problem instead of loading the latest saved audit', async (t) => {
  const {element} = await loadPlanner(t, undefined, {}, {path: 'pages/schedule.html?copy=missing'});
  assert.equal(element('#generate-schedule').disabled, true);
  assert.match(element('#generate-hint').textContent, /Unable to load this copy/);
  assert.equal(window.sessionStorage.getItem(auditKey), null);
});

test('generated results survive reload in the same tab and stay out of a fresh tab', async (t) => {
  const session = new Map();
  const storage = {};
  await t.test('generate', async (t) => {
    const {element} = await loadPlanner(t, undefined, storage, {session});
    element('#desired-courses').value = 'CSE 401';
    await element('#schedule-preferences').listeners.input();
    await element('#generate-schedule').listeners.click();
    assert.equal(savedSchedule().groups[0].courses[0].code, 'CSE 401');
    assert.equal(window.location.hash, '');
  });
  await t.test('reload with the same session', async (t) => {
    const {element} = await loadPlanner(t, undefined, storage, {session});
    assert.equal(element('.schedule-results').hidden, false);
    assert.match(element('#schedule-status').textContent, /1 course recommended/);
    assert.equal(element('#desired-courses').value, 'CSE 401');
  });
  await t.test('open a new session with the same extension storage', async (t) => {
    const {element} = await loadPlanner(t, undefined, storage);
    assert.equal(element('.schedule-results').hidden, true);
    assert.equal(savedSchedule(), null);
  });
});

test('the planner displays a generated result when the browser rejects the storage write', async (t) => {
  const {element} = await loadPlanner(t, {groups: [{quarter: 'Autumn', courses: []}]});
  window.sessionStorage.setItem = () => { throw new Error('Storage unavailable'); };
  element('#desired-courses').value = 'CSE 401';
  await element('#generate-schedule').listeners.click();
  assert.equal(element('.schedule-results').hidden, false);
  assert.match(element('#schedule-status').textContent, /1 course recommended.*could not be saved/);
  assert.equal(savedSchedule(), null);
  assert.equal(window.location.hash, '');
});

test('reset saves form defaults over an older result without regenerating', async (t) => {
  const storage = {};
  const {element} = await loadPlanner(t, {
    groups: [{quarter: 'Winter', courses: []}],
    options: {startQuarter: 'Winter', startYear: 2030, maxCourses: 1, desired: ['CSE 401']},
  }, storage);
  const previousResult = savedSchedule();
  element('#schedule-preferences').form = {reset() {
    element('#start-quarter').value = 'Autumn';
    element('#start-year').value = '2026';
    element('#max-cs-courses').value = '3';
    element('#desired-courses').value = '';
  }};
  await element('#reset-preferences').listeners.click();
  assert.deepEqual(storage.schedulePreferences, {
    startQuarter: 'Autumn', startYear: 2026, maxCourses: 3, desiredCourses: '',
  });
  assert.deepEqual(savedSchedule(), previousResult);
});

test('fresh planner waits for Generate and can retry after a catalog error', async (t) => {
  const {element} = await loadPlanner(t, undefined, {
    importedDars: [[], [{name: 'CSE 4XX', notes: 'https://example.com/#core'}]],
  });
  assert.equal(window.location.hash, '');
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(element('#schedule-status').textContent, '');
  assert.equal(element('#generate-schedule').disabled, false);

  globalThis.fetch = async () => ({ok: false});
  await element('#generate-schedule').listeners.click();
  assert.equal(element('.schedule-results').hidden, true);
  assert.match(element('#generate-hint').textContent, /Unable to load the course catalog/);

  globalThis.fetch = async (path) => ({
    ok: true, json: async () => path.endsWith('uw_cse_core_courses.json') ? [{code: 'CSE 421'}] : [
      {code: 'CSE 401', credits_min: 4, credits_max: 4, prerequisite_courses: []},
      {code: 'CSE 421', credits_min: 3, credits_max: 3, prerequisite_courses: []},
    ],
  });
  await element('#generate-schedule').listeners.click();
  assert.equal(element('.schedule-results').hidden, false);
  const {groups} = savedSchedule();
  assert.equal(window.location.hash, '');
  assert.equal(groups[0].courses[0].code, 'CSE 421');
  assert.equal(element('#schedule-quarters').children.length, 3);
});

test('results page keeps its own audit and schedule when the saved audit changes or is deleted', async (t) => {
  const {element, setAudit} = await loadPlanner(t, {
    groups: [{quarter: 'Autumn', courses: []}], warnings: [],
    options: {maxCourses: 1, desired: ['CSE 401'], startQuarter: 'Winter', startYear: 2028},
  });
  assert.equal(element('.schedule-results').hidden, false);
  assert.equal(element('#max-cs-courses').value, '1');
  assert.equal(element('#start-quarter').value, 'Winter');
  assert.equal(element('#start-year').value, '2028');
  assert.equal(element('#desired-courses').value, 'CSE 401');
  assert.equal(element('#generate-schedule').disabled, false);

  await element('#generate-schedule').listeners.click();
  let saved = savedSchedule();
  assert.equal(saved.groups[0].courses[0].code, 'CSE 401');
  assert.deepEqual(saved.groups.map((group) => group.quarter), ['Winter 2028', 'Spring 2028', 'Autumn 2028']);
  assert.equal(element('#schedule-quarters').children.length, 3);
  assert.match(element('#schedule-status').textContent, /1 course recommended/);

  element('#desired-courses').value = 'not a course';
  const previousResult = savedSchedule();
  await element('#generate-schedule').listeners.click();
  assert.deepEqual(savedSchedule(), previousResult);
  assert.match(element('#generate-hint').textContent, /Invalid course/);

  element('#desired-courses').value = 'CSE 401';
  element('#max-cs-courses').value = '0';
  await element('#generate-schedule').listeners.click();
  saved = savedSchedule();
  assert.ok(saved.groups.every((group) => group.courses.length === 0));
  assert.equal(saved.options.maxCourses, 0);

  const replacement = [[], [{name: 'XXX', courseType: ['W'], credits: 2}]];
  const replacementInfo = {importedAt: '2026-11-25T12:00:00.000Z'};
  await setAudit(replacement, replacementInfo);
  assert.equal(element('.schedule-results').hidden, false);
  assert.deepEqual(savedSchedule(), saved);
  assert.deepEqual(JSON.parse(window.sessionStorage.getItem(auditKey)).importedDars, [[], []]);

  await setAudit(undefined);
  assert.equal(element('#generate-schedule').disabled, false);
  assert.equal(element('#duplicate-planner').disabled, false);
  assert.equal(element('#planner-open-dars').hidden, true);
  assert.equal(element('.schedule-results').hidden, false);
  assert.deepEqual(savedSchedule(), saved);
  assert.deepEqual(JSON.parse(window.sessionStorage.getItem(auditKey)).importedDars, [[], []]);
});

test('a planner for a writing requirement renders its gen-ed template', async (t) => {
  const {element} = await loadPlanner(t, undefined, {
    importedDars: [[], [{name: 'XXX', courseType: ['W'], credits: 2}]],
  });
  await element('#generate-schedule').listeners.click();
  const saved = savedSchedule();
  assert.equal(saved.groups[0].courses[0].isPlaceholder, true);
  assert.equal(saved.groups[0].courses[0].credits, '2');
  const template = element('#schedule-quarters').children[0].children[1].children[0];
  assert.equal(template.className, 'gen-ed-template');
  assert.equal(template.children[0].textContent, 'Writing placeholder');
  assert.match(template.children[1].textContent, /Choose a course/);
  assert.equal(template.children[2].textContent, '2 credits');
  assert.match(element('#schedule-status').textContent, /Includes 1 gen-ed template/);
});

test('schedule templates render section times, weekend meetings, and empty states', async (t) => {
  const {element} = await loadPlanner(t, {
    groups: [
      {quarter: 'Winter 2027', courses: [
        {
          code: 'CSE 401',
          title: 'Compilers <lab>',
          credits: '4',
          sections: [
            {type: 'lecture', section: 'A', sln: '12345',
              meetings: [{days: ['M', 'W'], start_time: '09:00', end_time: '09:50'}]},
            {type: 'quiz', section: 'AA',
              meetings: [{days: ['M', 'Sa'], start_time: '08:30', end_time: '09:00'}]},
          ],
        },
        {code: 'CSE 421', credits: ''},
      ]},
      {quarter: 'Spring 2027', courses: []},
    ],
  });
  const [winter, spring] = element('#schedule-quarters').children;
  const [timed, untimed] = winter.querySelector('ul').children;
  assert.equal(winter.querySelector('h3').textContent, 'Winter 2027');
  assert.equal(spring.querySelector('p').textContent, 'No courses recommended yet.');
  assert.equal(spring.querySelector('ul'), null);
  assert.equal(timed.querySelector('strong').textContent, 'CSE 401 — Compilers <lab>');
  assert.equal(timed.querySelector('.gen-ed-explanation'), null);
  assert.equal(untimed.querySelector('.course-credits'), null);
  assert.equal(untimed.querySelector('.no-times').textContent, 'Meeting times not available');

  const [lecture, quiz] = timed.querySelector('.course-sections').children;
  assert.equal(lecture.querySelector('.section-time').textContent, 'MW 9:00–9:50 AM');
  assert.equal(lecture.querySelector('.section-sln').textContent, 'SLN 12345');
  assert.equal(quiz.className, 'section-quiz');
  assert.equal(quiz.querySelector('.section-sln'), null);

  const weekly = element('#schedule-weekly');
  assert.equal(weekly.hidden, false);
  assert.equal(weekly.children.length, 1);
  assert.match(element('#schedule-status').textContent, /Includes meeting times for Winter 2027\.$/);
  const grid = weekly.querySelector('.weekly-grid-weekend');
  assert.equal(grid.children.length, 7);
  const [monday, tuesday, wednesday, , , saturday] = grid.children;
  assert.deepEqual(monday.querySelector('.weekly-list').children.map((row) =>
    row.querySelector('.weekly-time').textContent), ['8:30–9:00 AM', '9:00–9:50 AM']);
  assert.equal(tuesday.querySelector('.weekly-empty').textContent, 'No scheduled classes');
  assert.equal(wednesday.querySelector('.weekly-meta').textContent, 'Lecture A · SLN 12345');
  assert.equal(saturday.querySelector('h4').textContent, 'Saturday');
  assert.equal(saturday.querySelector('.weekly-empty'), null);
  assert.equal(saturday.querySelector('.weekly-quiz').querySelector('.weekly-time').textContent,
      '8:30–9:00 AM');
  assert.equal(saturday.querySelector('.weekly-course').textContent, 'CSE 401');
});

test('a saved result from a different audit opens with preferences and no stale schedule', async (t) => {
  const {element} = await loadPlanner(t, {
    groups: [{quarter: 'Autumn', courses: []}],
    auditImportedAt: '2026-11-18T12:00:00.000Z',
    options: {maxCourses: 2},
  }, {importedDarsInfo: {importedAt: '2026-11-19T12:00:00.000Z'}});
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(savedSchedule(), null);
  assert.equal(element('#max-cs-courses').value, '2');
});

test('generation in flight finishes after the saved audit is deleted', async (t) => {
  const {element, setAudit} = await loadPlanner(t);
  let finishFetch;
  const catalog = new Promise((resolve) => { finishFetch = resolve; });
  globalThis.fetch = () => catalog;
  const generation = element('#generate-schedule').listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  await setAudit(undefined);
  finishFetch({ok: true, json: async () => []});
  await generation;
  assert.ok(savedSchedule());
  assert.equal(element('.schedule-results').hidden, false);
  assert.equal(element('#generate-schedule').disabled, false);
  assert.equal(element('#planner-open-dars').hidden, true);
});

test('Computer Engineering major loads uw_ce catalogs instead of uw_cse core/fundamental catalogs', async (t) => {
  const storage = {importedDarsInfo: {major: 'Computer Engineering', importedAt: '2026-11-24T12:00:00.000Z'}};
  storage.importedDars = [
    ['CSE 123', 'CSE 311', 'CSE 332', 'CSE 351', 'CSE 369', 'MATH 126', 'PHYS 122'],
    [
      'E E 205',
      {name: 'CSE 4XX', notes: 'https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core'},
    ],
  ];
  const {element} = await loadPlanner(t, undefined, storage);
  const fetched = [];
  globalThis.fetch = async (path) => {
    fetched.push(path);
    const json = await fs.readFile(`./extension/${path}`, 'utf8');
    return {ok: true, json: async () => JSON.parse(json)};
  };
  element('#max-cs-courses').value = '1';
  await element('#generate-schedule').listeners.click();
  // Course offerings (bundled copy, plus the background refresh) are covered by their own tests.
  assert.deepEqual(fetched.filter((path) => !path.includes('offerings')).sort(), [
    'data/uw_ce_core_courses.json',
    'data/uw_ce_fundamental_courses.json',
    'data/uw_cse_courses.json',
    'data/uw_ee_courses.json',
  ]);
  const {groups, warnings} = savedSchedule();
  assert.deepEqual(warnings, []);
  // E E 205 (fundamental) is prioritized over CSE 474 (CE core, which beats CS-only core like CSE 421).
  assert.equal(groups[0].courses[0].code, 'E E 205');
  const ceCore = JSON.parse(await fs.readFile('./extension/data/uw_ce_core_courses.json', 'utf8'));
  const ceCoreCodes = new Set(ceCore.map((course) => course.code));
  assert.ok(ceCoreCodes.has(groups[1].courses[0].code));
});

test('Computer Science major uses uw_cse catalogs and does not load uw_ce catalogs', async (t) => {
  const storage = {importedDarsInfo: {major: 'Computer Science', importedAt: '2026-11-24T12:00:00.000Z'}};
  storage.importedDars = [
    ['CSE 123', 'CSE 311', 'CSE 332', 'CSE 351'],
    [{name: 'CSE 4XX', notes: 'https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core'}],
  ];
  const {element} = await loadPlanner(t, undefined, storage);
  const fetched = [];
  globalThis.fetch = async (path) => {
    fetched.push(path);
    const json = await fs.readFile(`./extension/${path}`, 'utf8');
    return {ok: true, json: async () => JSON.parse(json)};
  };
  await element('#generate-schedule').listeners.click();
  // Course offerings (bundled copy, plus the background refresh) are covered by their own tests.
  assert.deepEqual(fetched.filter((path) => !path.includes('offerings')).sort(), [
    'data/uw_cse_core_courses.json',
    'data/uw_cse_courses.json',
    'data/uw_cse_fundamental_courses.json',
  ]);
});

test('Data Science major loads uw_csed catalogs and prioritizes DS fundamentals over core courses', async (t) => {
  const storage = {importedDarsInfo: {major: 'Computer Science: Data Science', importedAt: '2026-11-24T12:00:00.000Z'}};
  storage.importedDars = [
    ['CSE 123', 'CSE 311', 'CSE 312', 'CSE 331', 'CSE 332', 'CSE 344', 'CSE 351', 'MATH 208'],
    ['CSE 403', 'CSE 446', 'SOC 225'],
  ];
  const {element} = await loadPlanner(t, undefined, storage);
  const fetched = [];
  globalThis.fetch = async (path) => {
    fetched.push(path);
    const json = await fs.readFile(`./extension/${path}`, 'utf8');
    return {ok: true, json: async () => JSON.parse(json)};
  };
  element('#max-cs-courses').value = '1';
  await element('#generate-schedule').listeners.click();
  // Course offerings (bundled copy, plus the background refresh) are covered by their own tests.
  assert.deepEqual(fetched.filter((path) => !path.includes('offerings')).sort(), [
    'data/uw_cse_core_courses.json',
    'data/uw_cse_courses.json',
    'data/uw_cse_fundamental_courses.json',
    'data/uw_csed_courses.json',
    'data/uw_csed_fundamental_courses.json',
  ]);
  const {groups, warnings} = savedSchedule();
  assert.deepEqual(warnings, []);
  // CSE 446 (DS fundamental + core, 103) beats SOC 225 (DS fundamental, 102) and CSE 403 (core only, 101).
  assert.equal(groups[0].courses[0].code, 'CSE 446');
  assert.equal(groups[1].courses[0].code, 'SOC 225');
  assert.equal(groups[2].courses[0].code, 'CSE 403');
});

test('opening the planner refreshes offerings and ratings in the background', async (t) => {
  // Every planner in this file shares one offerings.js and ratings.js, which join a refresh already
  // in flight instead of starting another. Let any refresh left over from an earlier test finish
  // first. With chrome.* torn down by that test, these calls fail before they can make a request.
  t.mock.method(console, 'warn', () => {});
  const {refreshOfferings} = await import('../extension/scripts/offerings.js');
  const {refreshRatings} = await import('../extension/scripts/ratings.js');
  await Promise.all([refreshOfferings(), refreshRatings()]);
  const {requests} = await loadPlanner(t);
  assert.deepEqual(requests.filter((url) => url.startsWith('https://')).sort(), [
    'https://allenplan-offerings.baden-schroeder.workers.dev/v1/offerings.json',
    'https://allenplan-offerings.baden-schroeder.workers.dev/v1/ratings.json',
  ]);
});

test('generated results show when and by whom each course is taught', async (t) => {
  const {element} = await loadPlanner(t);
  element('#desired-courses').value = 'CSE 401, CSE 402, CSE 403';
  element('#start-quarter').value = 'Autumn';
  element('#start-year').value = '2026';
  const course = (code) => ({code, title: code, credits_min: 4, credits_max: 4, prerequisite_courses: []});
  globalThis.fetch = async (path) => {
    if (path.startsWith('https://')) return new Response(null, {status: 503});
    const body = path === 'data/uw_cse_offerings.json' ? {
      schemaVersion: 1, year: '2026-2027', courses: [
        {code: 'CSE 401', quarters: {Winter: {status: 'offered', instructors: ['Bernstein'], sections: 1}}},
        {code: 'CSE 402', quarters: {Autumn: {status: 'maybe'}}},
        {code: 'CSE 403', quarters: {Autumn: {status: 'offered', instructors: [], sections: 1}}},
      ],
    } : path === 'data/uw_cse_courses.json' ? [course('CSE 401'), course('CSE 402'), course('CSE 403')] : [];
    return {ok: true, json: async () => body};
  };
  await element('#generate-schedule').listeners.click();

  const {groups} = savedSchedule();
  assert.deepEqual(groups.map((group) => group.courses.map((c) => c.code)),
      [['CSE 402', 'CSE 403'], ['CSE 401'], []]);
  const notes = element('#schedule-quarters').children.map((section) =>
    (section.children[1]?.children ?? []).map((item) => {
      const note = item.children.find((child) => /offering/.test(child.className ?? ''));
      return note && [note.className, note.textContent];
    }));
  assert.deepEqual(notes[0], [
    ['offering unconfirmed', 'May be offered (not confirmed)'],
    ['offering', 'Offered · instructor TBD'],
  ]);
  assert.deepEqual(notes[1], [['offering', 'Instructor: Bernstein']]);
});

test('saved results without offerings still render', async (t) => {
  const {element} = await loadPlanner(t, {
    groups: [{quarter: 'Autumn', courses: [{code: 'CSE 401', title: 'Compilers', credits: '4'}]}],
    warnings: [],
  });
  const item = element('#schedule-quarters').children[0].children[1].children[0];
  assert.deepEqual(item.children.map((child) => child.textContent), ['CSE 401 — Compilers', '4 credits']);
});

/** All text in a test element, including its children (the test DOM doesn't compute it). */
function allText(element) {
  return element.textContent + element.children.map(allText).join('');
}

test('instructor ratings link to RateMyProfessors and add the credit line', async (t) => {
  const {element} = await loadPlanner(t);
  element('#desired-courses').value = 'CSE 401, CSE 403';
  const course = (code) => ({code, title: code, credits_min: 4, credits_max: 4, prerequisite_courses: []});
  const offerings = {schemaVersion: 1, year: '2026-2027', courses: [
    {code: 'CSE 401', quarters: {Autumn: {status: 'offered', instructors: ['Ada', 'Ben'], sections: 2}}},
    {code: 'CSE 403', quarters: {Autumn: {status: 'offered', instructors: ['Cy'], sections: 1}}},
  ]};
  const ratings = {schemaVersion: 1, source: 'RateMyProfessors', instructors: {
    Ada: {name: 'Ada Lovelace', rmpId: 11, rating: 4.25, count: 12},
    Ben: {name: 'Ben New', rmpId: 12, rating: 0, count: 0},
  }};
  // Ratings are only ever read from the cache, so put them there first.
  await chrome.storage.local.set({instructorRatings: {data: ratings, etag: null, fetchedAt: Date.now()}});
  globalThis.fetch = async (path) => {
    if (path.startsWith('https://')) return new Response(null, {status: 503});
    const body = path === 'data/uw_cse_offerings.json' ? offerings :
      path === 'data/uw_cse_courses.json' ? [course('CSE 401'), course('CSE 403')] : [];
    return {ok: true, json: async () => body};
  };
  await element('#generate-schedule').listeners.click();

  const rows = element('#schedule-quarters').children[0].children[1].children;
  const note = (row) => row.children.find((child) => /\boffering\b/.test(child.className));
  const rated = note(rows.find((row) => /CSE 401/.test(row.children[0].textContent)));
  assert.equal(allText(rated), 'Instructors: Ada ★ 4.3 (12 ratings), Ben no ratings yet');
  const links = rated.children.filter((child) => child.tagName === 'a');
  assert.deepEqual(links.map(({href, target, rel, title}) => ({href, target, rel, title})), [
    {href: 'https://www.ratemyprofessors.com/professor/11', target: '_blank',
      rel: 'noopener noreferrer', title: 'Ada Lovelace on RateMyProfessors'},
    {href: 'https://www.ratemyprofessors.com/professor/12', target: '_blank',
      rel: 'noopener noreferrer', title: 'Ben New on RateMyProfessors'},
  ]);
  const unrated = note(rows.find((row) => /CSE 403/.test(row.children[0].textContent)));
  assert.equal(unrated.textContent, 'Instructor: Cy');
  assert.equal(element('#ratings-attribution').hidden, false);
});
