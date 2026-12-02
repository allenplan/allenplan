import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

let plannerInstance = 0;

/** Opens the planner with a saved audit and an optional previously generated result. */
async function loadPlanner(t, initial, storage = {}) {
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
  globalThis.window = {
    location: {hash: initial ? `#${encodeURIComponent(JSON.stringify(initial))}` : ''},
    history: {replaceState: (_state, _title, url) => {
      window.location.hash = new URL(url, 'chrome-extension://test/pages/schedule.html').hash;
    }},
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
    element,
    requests,
    setAudit(value) {
      audit = value;
      onStorageChange({importedDars: {newValue: value}}, 'local');
    },
  };
}

test('planner restores ungenerated preferences independently of the audit and URL', async (t) => {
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
    assert.equal(window.location.hash, '');
    setAudit(null);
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

test('reset saves form defaults over an older result without regenerating', async (t) => {
  const storage = {};
  const {element} = await loadPlanner(t, {
    groups: [{quarter: 'Winter', courses: []}],
    options: {startQuarter: 'Winter', startYear: 2030, maxCourses: 1, desired: ['CSE 401']},
  }, storage);
  const previousResult = window.location.hash;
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
  assert.equal(window.location.hash, previousResult);
});

test('fresh planner waits for Generate and can retry after a catalog error', async (t) => {
  const {element, setAudit} = await loadPlanner(t);
  assert.equal(window.location.hash, '');
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(element('#schedule-status').textContent, '');
  assert.equal(element('#generate-schedule').disabled, false);

  setAudit([[], [{name: 'CSE 4XX', notes: 'https://example.com/#core'}]]);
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
  const {groups} = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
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
  let saved = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
  assert.equal(saved.groups[0].courses[0].code, 'CSE 401');
  assert.deepEqual(saved.groups.map((group) => group.quarter), ['Winter 2028', 'Spring 2028', 'Autumn 2028']);
  assert.equal(element('#schedule-quarters').children.length, 3);
  assert.match(element('#schedule-status').textContent, /1 course recommended/);

  element('#desired-courses').value = 'not a course';
  const previousHash = window.location.hash;
  await element('#generate-schedule').listeners.click();
  assert.equal(window.location.hash, previousHash);
  assert.match(element('#generate-hint').textContent, /Invalid course/);

  element('#desired-courses').value = 'CSE 401';
  element('#max-cs-courses').value = '0';
  await element('#generate-schedule').listeners.click();
  saved = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
  assert.ok(saved.groups.every((group) => group.courses.length === 0));
  assert.equal(saved.options.maxCourses, 0);

  setAudit([[], [{name: 'XXX', courseType: ['W'], credits: 2}]]);
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(window.location.hash, '');
  assert.equal(element('#start-year').value, '2028');
  element('#desired-courses').value = '';
  await element('#generate-schedule').listeners.click();
  saved = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
  assert.equal(saved.groups[0].courses[0].isPlaceholder, true);
  assert.equal(saved.groups[0].courses[0].credits, '2');
  const template = element('#schedule-quarters').children[0].children[1].children[0];
  assert.equal(template.className, 'gen-ed-template');
  assert.equal(template.children[0].textContent, 'Writing placeholder');
  assert.match(template.children[1].textContent, /Choose a course/);
  assert.equal(template.children[2].textContent, '2 credits');
  assert.match(element('#schedule-status').textContent, /Includes 1 gen-ed template/);

  setAudit(null);
  assert.equal(element('#generate-schedule').disabled, true);
  assert.equal(element('#planner-open-dars').hidden, false);
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(element('#schedule-quarters').children.length, 0);
  assert.equal(window.location.hash, '');
  const savedHash = window.location.hash;
  await element('#generate-schedule').listeners.click();
  assert.equal(window.location.hash, savedHash);
  assert.match(element('#generate-hint').textContent, /Import your DARS audit/);
  setAudit([[], []]);
  assert.equal(element('#generate-schedule').disabled, false);
  assert.equal(element('#planner-open-dars').hidden, true);
});

test('a result URL from a different audit opens with preferences and no stale schedule', async (t) => {
  const {element} = await loadPlanner(t, {
    groups: [{quarter: 'Autumn', courses: []}],
    auditImportedAt: '2026-11-18T12:00:00.000Z',
    options: {maxCourses: 2},
  }, {importedDarsInfo: {importedAt: '2026-11-19T12:00:00.000Z'}});
  assert.equal(element('.schedule-results').hidden, true);
  assert.equal(window.location.hash, '');
  assert.equal(element('#max-cs-courses').value, '2');
});

test('generation in flight cannot put a deleted audit back on screen', async (t) => {
  const {element, setAudit} = await loadPlanner(t);
  let finishFetch;
  const catalog = new Promise((resolve) => { finishFetch = resolve; });
  globalThis.fetch = () => catalog;
  const generation = element('#generate-schedule').listeners.click();
  await new Promise((resolve) => setImmediate(resolve));
  setAudit(null);
  finishFetch({ok: true, json: async () => []});
  await generation;
  assert.equal(window.location.hash, '');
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
  setAudit([
    ['CSE 123', 'CSE 311', 'CSE 332', 'CSE 351', 'CSE 369', 'MATH 126', 'PHYS 122'],
    [
      'E E 205',
      {name: 'CSE 4XX', notes: 'https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core'},
    ],
  ]);
  element('#max-cs-courses').value = '1';
  await element('#generate-schedule').listeners.click();
  // Course offerings (bundled copy, plus the background refresh) are covered by their own tests.
  assert.deepEqual(fetched.filter((path) => !path.includes('offerings')).sort(), [
    'data/uw_ce_core_courses.json',
    'data/uw_ce_fundamental_courses.json',
    'data/uw_cse_courses.json',
    'data/uw_ee_courses.json',
  ]);
  const {groups, warnings} = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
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
  setAudit([
    ['CSE 123', 'CSE 311', 'CSE 332', 'CSE 351'],
    [{name: 'CSE 4XX', notes: 'https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core'}],
  ]);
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
  const {element, setAudit} = await loadPlanner(t, undefined, storage);
  const fetched = [];
  globalThis.fetch = async (path) => {
    fetched.push(path);
    const json = await fs.readFile(`./extension/${path}`, 'utf8');
    return {ok: true, json: async () => JSON.parse(json)};
  };
  setAudit([
    ['CSE 123', 'CSE 311', 'CSE 312', 'CSE 331', 'CSE 332', 'CSE 344', 'CSE 351', 'MATH 208'],
    ['CSE 403', 'CSE 446', 'SOC 225'],
  ]);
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
  const {groups, warnings} = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
  assert.deepEqual(warnings, []);
  // CSE 446 (DS fundamental + core, 103) beats SOC 225 (DS fundamental, 102) and CSE 403 (core only, 101).
  assert.equal(groups[0].courses[0].code, 'CSE 446');
  assert.equal(groups[1].courses[0].code, 'SOC 225');
  assert.equal(groups[2].courses[0].code, 'CSE 403');
});

test('opening the planner refreshes course offerings in the background', async (t) => {
  // Every planner in this file shares one offerings.js, which joins a refresh already in flight
  // instead of starting another. Let any refresh left over from an earlier test finish first.
  // With chrome.* torn down by that test, this call fails before it can make a request.
  t.mock.method(console, 'warn', () => {});
  const {refreshOfferings} = await import('../extension/scripts/offerings.js');
  await refreshOfferings();
  const {requests} = await loadPlanner(t);
  assert.deepEqual(requests.filter((url) => url.startsWith('https://')),
      ['https://allenplan-offerings.baden-schroeder.workers.dev/v1/offerings.json']);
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

  const {groups} = JSON.parse(decodeURIComponent(window.location.hash.slice(1)));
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

test('older result URLs without offerings still render', async (t) => {
  const {element} = await loadPlanner(t, {
    groups: [{quarter: 'Autumn', courses: [{code: 'CSE 401', title: 'Compilers', credits: '4'}]}],
    warnings: [],
  });
  const item = element('#schedule-quarters').children[0].children[1].children[0];
  assert.deepEqual(item.children.map((child) => child.textContent), ['CSE 401 — Compilers', '4 credits']);
});
