import assert from 'node:assert/strict';
import test from 'node:test';

const darsUrl = 'https://myplan.uw.edu/audit/#/degree';
const plannerUrl = 'chrome-extension://test/pages/schedule.html';
const otherUrl = 'https://example.org/';
const existingAudit = [['CSE 100'], ['CSE 200']];
const newAudit = [[{name: 'CSE 101'}], [{name: 'CSE 201'}]];
const buttonIds = ['import-dars', 'open-planner', 'open-dars', 'delete-imported-data'];
let popupInstance = 0;

/** Opens a popup with a mock active tab and local storage. */
async function loadPopup(t, audit, url, {major = 'Computer Science', info} = {}) {
  const elements = new Map();
  const element = (id) => elements.get(id);
  for (const id of ['popup-actions', 'popup-status', 'audit-major', 'saved-audit', 'open-help', ...buttonIds]) {
    elements.set(id, {
      hidden: true, disabled: false, textContent: id === 'open-planner' ? 'Open planner' : '', className: '',
      addEventListener(event, callback) { this[event] = callback; },
    });
  }
  const tab = {id: 42, active: true, url};
  const opened = [];
  const writes = [];
  const entries = {};
  const created = [];
  let onUpdated;
  let onStorageChange;
  let nextMajorCheck;
  globalThis.window = {
    setTimeout(callback) { nextMajorCheck = callback; return 1; },
    clearTimeout() { nextMajorCheck = null; },
  };
  t.mock.method(globalThis, 'fetch', () => assert.fail('Popup attempted to generate a schedule'));
  globalThis.document = {querySelector: (selector) => element(selector.slice(1))};
  globalThis.chrome = {
    runtime: {getURL: (path) => `chrome-extension://test/${path}`},
    storage: {
      local: {
        get: async () => ({importedDars: audit, importedDarsInfo: info}),
        set: async (value) => {
          writes.push(value);
          audit = value.importedDars;
          info = value.importedDarsInfo;
          onStorageChange({importedDars: {newValue: audit}}, 'local');
        },
        remove: async (keys) => {
          const changes = {};
          if (keys.includes('importedDars')) {
            changes.importedDars = {oldValue: audit};
            audit = undefined;
          }
          if (keys.includes('importedDarsInfo')) {
            changes.importedDarsInfo = {oldValue: info};
            info = undefined;
          }
          onStorageChange(changes, 'local');
        },
      },
      session: {
        get: async () => entries,
        set: async (values) => Object.assign(entries, values),
      },
      onChanged: {addListener(callback) { onStorageChange = callback; }},
    },
    scripting: {executeScript: async ({args}) => {
      if (!major) return [{result: {error: 'Open a supported audit in DARS.'}}];
      return [{result: args[2] ? {major, audit: newAudit} : {major}}];
    }},
    tabs: {
      query: async () => [tab],
      create: async ({url, active}) => {
        if (url !== 'about:blank') opened.push(url);
        const tab = {id: 50 + created.length, url, active};
        created.push(tab);
        return tab;
      },
      update: async (id, props) => {
        const tab = created.find((tab) => tab.id === id);
        Object.assign(tab, props);
        if (props.url) opened.push(props.url);
        return tab;
      },
      onUpdated: {addListener(callback) { onUpdated = callback; }},
      onActivated: {addListener() {}},
    },
  };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.chrome;
    delete globalThis.window;
  });
  await import(`../extension/scripts/popup.js?test=${popupInstance++}`);
  await new Promise((resolve) => setImmediate(resolve));
  return {
    element, opened, writes, entries, created,
    async changeDegree(value) {
      major = value;
      await nextMajorCheck();
    },
    visible: () => element('popup-actions').hidden ? [] : buttonIds.filter((id) => !element(id).hidden),
    async navigate(url, pendingUrl) {
      Object.assign(tab, {url, pendingUrl});
      onUpdated(tab.id, {status: 'loading'}, tab);
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

const cases = [
  ['no audit on DARS', null, darsUrl, ['import-dars']],
  ['no audit elsewhere', null, otherUrl, ['open-dars']],
  ['no audit on the planner', null, plannerUrl, ['open-dars']],
  ['saved audit on DARS', existingAudit, darsUrl, ['import-dars', 'open-planner', 'delete-imported-data']],
  ['saved audit on a planner result', existingAudit, plannerUrl + '#result', ['open-dars', 'delete-imported-data']],
  ['saved audit elsewhere', existingAudit, otherUrl, ['open-planner', 'open-dars', 'delete-imported-data']],
];

for (const [name, audit, url, buttons] of cases) {
  test(name, async (t) => {
    const ui = await loadPopup(t, audit, url);
    assert.deepEqual(ui.visible(), buttons);
    assert.equal(ui.element('open-help').hidden, false);
    if (buttons[0] === 'import-dars') {
      assert.equal(ui.element('import-dars').textContent,
          audit ? 'Reimport DARS' : 'Import DARS');
      assert.equal(ui.element('import-dars').disabled, false);
      assert.equal(ui.element('audit-major').textContent, 'Computer Science audit · Opens planner in a new tab');
    } else {
      assert.equal(ui.element(buttons[0]).className, 'primary');
      await ui.element(buttons[0]).click();
      assert.deepEqual(ui.opened, [buttons[0] === 'open-dars' ? darsUrl : plannerUrl]);
    }
  });
}

test('Help is hidden on the Help page and available again after navigation', async (t) => {
  const ui = await loadPopup(t, existingAudit, 'chrome-extension://test/pages/help.html#planner');
  assert.equal(ui.element('open-help').hidden, true);
  assert.deepEqual(ui.visible(), ['open-planner', 'open-dars', 'delete-imported-data']);
  await ui.navigate(otherUrl);
  assert.equal(ui.element('open-help').hidden, false);
});

test('the saved-audit shortcut on DARS opens the planner without reimporting', async (t) => {
  const ui = await loadPopup(t, existingAudit, darsUrl);
  const scrape = t.mock.method(chrome.scripting, 'executeScript');
  const planner = ui.element('open-planner');
  assert.equal(planner.textContent, 'Open planner');
  await planner.click();
  assert.deepEqual(ui.opened, [plannerUrl]);
  assert.equal(scrape.mock.callCount(), 0);
  assert.deepEqual(ui.writes, []);

  await ui.navigate(otherUrl);
  assert.equal(planner.textContent, 'Open planner');
});

test('Open planner focuses the most recently used tab for the saved import across windows', async (t) => {
  const ui = await loadPopup(t, existingAudit, otherUrl, {info: {id: 'current'}});
  chrome.tabs.query = async () => [10, 11, 12, 13].map((id) => ({id, url: plannerUrl}));
  Object.assign(ui.entries, {
    'plannerTab:10': {importId: 'previous', lastUsed: 500},
    'plannerTab:11': {importId: 'current', lastUsed: 100},
    'plannerTab:12': {importId: 'current', lastUsed: 300},
  });
  const activate = t.mock.method(chrome.tabs, 'update', async () => ({windowId: 9}));
  chrome.windows = {update: t.mock.fn()};
  await ui.element('open-planner').click();
  assert.deepEqual(activate.mock.calls[0].arguments, [12, {active: true}]);
  assert.deepEqual(chrome.windows.update.mock.calls[0].arguments, [9, {focused: true}]);
  assert.deepEqual(ui.created, []);
});

test('the popup on an older planner offers the shortcut to the saved import', async (t) => {
  const ui = await loadPopup(t, existingAudit, otherUrl, {info: {id: 'current'}});
  ui.entries['plannerTab:42'] = {importId: 'previous', lastUsed: 500};
  await ui.navigate(plannerUrl);
  assert.deepEqual(ui.visible(), ['open-planner', 'open-dars', 'delete-imported-data']);
  ui.entries['plannerTab:42'].importId = 'current';
  await ui.navigate(plannerUrl);
  assert.deepEqual(ui.visible(), ['open-dars', 'delete-imported-data']);
});

test('Open planner creates a tab when only a previous import is open', async (t) => {
  const ui = await loadPopup(t, existingAudit, otherUrl, {info: {id: 'current'}});
  chrome.tabs.query = async () => [{id: 10, url: plannerUrl}];
  ui.entries['plannerTab:10'] = {importId: 'previous', lastUsed: 500};
  await ui.element('open-planner').click();
  assert.deepEqual(ui.opened, [plannerUrl]);
  assert.equal(ui.entries['plannerTab:50'].snapshot.importedDarsInfo.id, 'current');
});

for (const previous of [null, existingAudit]) {
  test(`${previous ? 'reimport' : 'first import'} opens a fresh planner with the exact imported audit`, async (t) => {
    const ui = await loadPopup(t, previous, darsUrl);
    const queryActive = chrome.tabs.query;
    chrome.tabs.query = (query) => query.active ? queryActive(query) : [{id: 12, url: plannerUrl}];
    await ui.element('import-dars').click();
    assert.equal(ui.writes.length, 1);
    const [{importedDars, importedDarsInfo}] = ui.writes;
    assert.deepEqual(importedDars, newAudit);
    assert.equal(importedDarsInfo.major, 'Computer Science');
    assert.ok(importedDarsInfo.id);
    assert.equal(new Date(importedDarsInfo.importedAt).toISOString(), importedDarsInfo.importedAt);
    assert.deepEqual(ui.opened, [plannerUrl]);
    assert.deepEqual(ui.entries['plannerTab:50'].snapshot.importedDars, importedDars);
    assert.deepEqual(ui.entries['plannerTab:50'].snapshot.importedDarsInfo, importedDarsInfo);
    assert.equal(ui.element('import-dars').textContent, 'Reimport DARS');
  });
}

test('failed reimport keeps the saved audit and its details and permits retry', async (t) => {
  const importedAt = '2026-11-19T12:47:35.000Z';
  const info = {major: 'Computer Engineering', importedAt};
  const ui = await loadPopup(t, existingAudit, darsUrl, {info});
  chrome.scripting.executeScript = async () => [{result: {error: 'Open a completed DARS audit.'}}];
  await ui.element('import-dars').click();
  assert.deepEqual(ui.writes, []);
  const timestamp = new Date(importedAt).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
  assert.equal(ui.element('saved-audit').textContent, `Imported · Computer Engineering · ${timestamp}`);
  assert.deepEqual(ui.opened, []);
  assert.deepEqual(ui.visible(), ['import-dars', 'open-planner', 'delete-imported-data']);
  assert.match(ui.element('popup-status').textContent, /Open a completed DARS audit/);
  assert.equal(ui.element('popup-actions').disabled, false);
});

test('tab creation failure after import offers the planner without reimporting', async (t) => {
  const ui = await loadPopup(t, null, darsUrl);
  const create = chrome.tabs.create;
  chrome.tabs.create = async () => { throw new Error('Tab unavailable'); };
  await ui.element('import-dars').click();
  assert.match(ui.element('popup-status').textContent, /Audit saved/);
  assert.ok(ui.visible().includes('open-planner'));
  chrome.tabs.create = create;
  await ui.element('open-planner').click();
  assert.deepEqual(ui.opened, [plannerUrl]);
  assert.equal(ui.writes.length, 1);
});

test('a failed handoff removes the temporary tab and keeps the saved audit available', async (t) => {
  const ui = await loadPopup(t, null, darsUrl);
  chrome.storage.session.set = async () => { throw new Error('Storage unavailable'); };
  chrome.tabs.remove = t.mock.fn();
  await ui.element('import-dars').click();
  assert.deepEqual(chrome.tabs.remove.mock.calls[0].arguments, [50]);
  assert.match(ui.element('popup-status').textContent, /Audit saved/);
  assert.ok(ui.visible().includes('open-planner'));
});

test('deletion permits retry and removes only audit data from local storage', async (t) => {
  const ui = await loadPopup(t, existingAudit, plannerUrl, {info: {id: 'saved'}});
  const {remove} = chrome.storage.local;
  const removeAudit = t.mock.method(chrome.storage.local, 'remove', async () => {
    throw new Error('Storage unavailable');
  });
  const tabEntry = {importId: 'saved', lastUsed: 100};
  ui.entries['plannerTab:42'] = {...tabEntry};
  await ui.element('delete-imported-data').click();
  assert.match(ui.element('popup-status').textContent, /Unable to delete/);
  assert.ok(ui.visible().includes('delete-imported-data'));
  removeAudit.mock.mockImplementation(remove);
  await ui.element('delete-imported-data').click();
  assert.deepEqual(removeAudit.mock.calls[1].arguments, [['importedDars', 'importedDarsInfo', 'auditDeletionId']]);
  assert.deepEqual(await chrome.storage.local.get(), {importedDars: undefined, importedDarsInfo: undefined});
  assert.deepEqual(ui.writes, []);
  assert.deepEqual(ui.entries['plannerTab:42'], tabEntry);
  assert.equal(ui.element('saved-audit').hidden, true);
  assert.deepEqual(ui.visible(), ['open-dars']);
  assert.equal(ui.element('popup-status').textContent, 'Saved audit deleted.');
});

test('an ineligible audit blocks only import and the heading updates on the same page', async (t) => {
  const ui = await loadPopup(t, existingAudit, darsUrl, {major: null});
  const button = ui.element('import-dars');
  assert.equal(button.disabled, true);
  assert.match(ui.element('audit-major').textContent, /Open a supported audit/);
  assert.equal(ui.element('saved-audit').textContent, 'Previously imported audit');
  await button.click();
  assert.deepEqual(ui.writes, []);
  await ui.element('open-planner').click();
  assert.deepEqual(ui.opened, [plannerUrl]);

  await ui.changeDegree('Computer Science: Data Science');
  assert.equal(button.disabled, false);
  assert.match(ui.element('audit-major').textContent, /Computer Science: Data Science audit/);
  await button.click();
  assert.equal(ui.writes[0].importedDarsInfo.major, 'Computer Science: Data Science');
});

test('navigation away from DARS removes the import action', async (t) => {
  const ui = await loadPopup(t, null, darsUrl);
  await ui.navigate(darsUrl, otherUrl);
  assert.deepEqual(ui.visible(), ['open-dars']);
  await ui.element('import-dars').click();
  assert.deepEqual(ui.writes, []);
  await ui.navigate(darsUrl);
  assert.deepEqual(ui.visible(), ['import-dars']);
});
