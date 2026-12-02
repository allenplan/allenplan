import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

let plannerInstance = 0;
const scheduleKey = 'generatedSchedule';
const auditKey = 'plannerAudit';

function savedSchedule() {
  return JSON.parse(window.sessionStorage.getItem(scheduleKey));
}

/** Opens the planner with a saved audit and an optional previously generated result. */
async function loadPlanner(t, initial, storage = {}, {session = new Map()} = {}) {
  const originals = new Map(['document', 'window', 'chrome', 'fetch'].map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  const node = () => ({
    children: [], listeners: {}, value: '', hidden: false, textContent: '',
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, handler) { this.listeners[name] = handler; },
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
  globalThis.document = {querySelector: element, createElement: node};
  if (initial) session.set(scheduleKey, JSON.stringify({warnings: [], auditImportedAt: null, ...initial}));
  globalThis.window = {
    location: new URL('chrome-extension://test/pages/schedule.html'),
    sessionStorage: {
      getItem: (key) => session.get(key) ?? null,
      setItem: (key, value) => { session.set(key, value); },
      removeItem: (key) => { session.delete(key); },
    },
  };
  let audit = [[], []];
  let onStorageChange;
  globalThis.chrome = {
    runtime: {getURL: (path) => path},
    storage: {
      local: {
        get: async (key) => Array.isArray(key) ? {importedDars: audit, importedDarsInfo: storage.importedDarsInfo} :
          {[key]: storage[key]},
        set: async (values) => { Object.assign(storage, values); },
      },
      onChanged: {addListener: (handler) => { onStorageChange = handler; }},
    },
  };
  globalThis.fetch = async () => ({ok: true, json: async () => [{
    code: 'CSE 401', title: 'Compilers', credits_min: 4, credits_max: 4,
    prerequisite_courses: [],
  }]});
  await import(`../extension/scripts/schedule-page.js?test=${plannerInstance++}`);
  await new Promise((resolve) => setImmediate(resolve));
  return {
    element,
    setAudit(value, info = storage.importedDarsInfo) {
      audit = value;
      storage.importedDarsInfo = info;
      return onStorageChange({
        importedDars: {newValue: value},
        importedDarsInfo: {newValue: info},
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
    await setAudit(null);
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
  assert.equal(get.mock.callCount(), 0);
  assert.ok(fetch.mock.calls.some(({arguments: [path]}) => path === 'data/uw_ce_core_courses.json'));
  assert.equal(savedSchedule().groups[0].courses[0].code, 'CSE 401');
  assert.equal(savedSchedule().auditImportedAt, info.importedAt);
});

test('a slow audit read cannot overwrite a newer import in the tab', async (t) => {
  const {setAudit} = await loadPlanner(t);
  const older = [[], ['CSE 401']];
  const newer = [[], ['CSE 421']];
  const readAudit = chrome.storage.local.get;
  let finishOlderRead;
  t.mock.method(chrome.storage.local, 'get', async (keys) => {
    const saved = await readAudit(keys);
    if (saved.importedDars === older) {
      await new Promise((resolve) => { finishOlderRead = resolve; });
    }
    return saved;
  });

  const olderImport = setAudit(older);
  await setAudit(newer);
  finishOlderRead();
  await olderImport;

  assert.deepEqual(JSON.parse(window.sessionStorage.getItem(auditKey)).importedDars, newer);
});

test('generated results survive reload in the same tab and stay out of a fresh tab', async (t) => {
  const session = new Map();
  const storage = {};
  await t.test('generate', async (t) => {
    const {element} = await loadPlanner(t, undefined, storage, {session});
    element('#desired-courses').value = 'CSE 401';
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
  const {element, setAudit} = await loadPlanner(t);
  assert.equal(window.location.hash, '');
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(element('#schedule-status').textContent, '');
  assert.equal(element('#generate-schedule').disabled, false);

  await setAudit([[], [{name: 'CSE 4XX', notes: 'https://example.com/#core'}]]);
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

test('results page restores preferences, regenerates in place, and tracks audit deletion', async (t) => {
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
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(savedSchedule(), null);
  assert.deepEqual(JSON.parse(window.sessionStorage.getItem(auditKey)), {
    importedDars: replacement, importedDarsInfo: replacementInfo,
  });
  assert.equal(element('#start-year').value, '2028');
  element('#desired-courses').value = '';
  await element('#generate-schedule').listeners.click();
  saved = savedSchedule();
  assert.equal(saved.groups[0].courses[0].isPlaceholder, true);
  assert.equal(saved.groups[0].courses[0].credits, '2');
  const template = element('#schedule-quarters').children[0].children[1].children[0];
  assert.equal(template.className, 'gen-ed-template');
  assert.equal(template.children[0].textContent, 'Writing placeholder');
  assert.match(template.children[1].textContent, /Choose a course/);
  assert.equal(template.children[2].textContent, '2 credits');
  assert.match(element('#schedule-status').textContent, /Includes 1 gen-ed template/);

  await setAudit(null);
  assert.equal(element('#generate-schedule').disabled, true);
  assert.equal(element('#planner-open-dars').hidden, false);
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(element('#schedule-quarters').children.length, 0);
  assert.equal(savedSchedule(), null);
  assert.equal(window.sessionStorage.getItem(auditKey), null);
  await element('#generate-schedule').listeners.click();
  assert.equal(savedSchedule(), null);
  assert.match(element('#generate-hint').textContent, /Import your DARS degree audit/);
  await setAudit([[], []]);
  assert.equal(element('#generate-schedule').disabled, false);
  assert.equal(element('#planner-open-dars').hidden, true);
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

test('generation in flight cannot put a deleted audit back on screen', async (t) => {
  const {element, setAudit} = await loadPlanner(t);
  let finishFetch;
  const catalog = new Promise((resolve) => { finishFetch = resolve; });
  globalThis.fetch = () => catalog;
  const generation = element('#generate-schedule').listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  await setAudit(null);
  finishFetch({ok: true, json: async () => []});
  await generation;
  assert.equal(savedSchedule(), null);
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(element('#generate-schedule').disabled, true);
  assert.equal(element('#planner-open-dars').hidden, false);
});

test('Computer Engineering major loads uw_ce catalogs instead of uw_cse core/fundamental catalogs', async (t) => {
  const storage = {importedDarsInfo: {major: 'Computer Engineering', importedAt: '2026-11-24T12:00:00.000Z'}};
  const {element, setAudit} = await loadPlanner(t, undefined, storage);
  const fetched = [];
  globalThis.fetch = async (path) => {
    fetched.push(path);
    const json = await fs.readFile(`./extension/${path}`, 'utf8');
    return {ok: true, json: async () => JSON.parse(json)};
  };
  await setAudit([
    ['CSE 123', 'CSE 311', 'CSE 332', 'CSE 351', 'CSE 369', 'MATH 126', 'PHYS 122'],
    [
      'E E 205',
      {name: 'CSE 4XX', notes: 'https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core'},
    ],
  ]);
  element('#max-cs-courses').value = '1';
  await element('#generate-schedule').listeners.click();
  assert.deepEqual(fetched.sort(), [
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
  const {element, setAudit} = await loadPlanner(t, undefined, storage);
  const fetched = [];
  globalThis.fetch = async (path) => {
    fetched.push(path);
    const json = await fs.readFile(`./extension/${path}`, 'utf8');
    return {ok: true, json: async () => JSON.parse(json)};
  };
  await setAudit([
    ['CSE 123', 'CSE 311', 'CSE 332', 'CSE 351'],
    [{name: 'CSE 4XX', notes: 'https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core'}],
  ]);
  await element('#generate-schedule').listeners.click();
  assert.deepEqual(fetched.sort(), [
    'data/uw_cse_core_courses.json',
    'data/uw_cse_courses.json',
    'data/uw_cse_fundamental_courses.json',
  ]);
});

test('Data Science major loads uw_csed catalogs and prioritizes DS fundamentals over core courses', async (t) => {
  const storage = {importedDarsInfo: {major: 'Computer Science: Data Science', importedAt: '2026-11-24T12:00:00.000Z'}};
  const {element, setAudit} = await loadPlanner(t, undefined, storage);
  const fetched = [];
  globalThis.fetch = async (path) => {
    fetched.push(path);
    const json = await fs.readFile(`./extension/${path}`, 'utf8');
    return {ok: true, json: async () => JSON.parse(json)};
  };
  await setAudit([
    ['CSE 123', 'CSE 311', 'CSE 312', 'CSE 331', 'CSE 332', 'CSE 344', 'CSE 351', 'MATH 208'],
    ['CSE 403', 'CSE 446', 'SOC 225'],
  ]);
  element('#max-cs-courses').value = '1';
  await element('#generate-schedule').listeners.click();
  assert.deepEqual(fetched.sort(), [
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
