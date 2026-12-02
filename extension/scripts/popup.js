import {DARS_ROOT, getDarsMajor, importDarsFromTab, isDarsTab} from './dars-import.js';
import {isImportedDars} from './schedule.mjs';
import {createPlanner, importId, openSavedPlanner, plannerTabKey} from './planner-tabs.js';

const PLANNER_URL = chrome.runtime.getURL('pages/schedule.html');
const HELP_URL = chrome.runtime.getURL('pages/help.html');

const actions = document.querySelector('#popup-actions');
const importButton = document.querySelector('#import-dars');
const plannerButton = document.querySelector('#open-planner');
const darsButton = document.querySelector('#open-dars');
const deleteButton = document.querySelector('#delete-imported-data');
const status = document.querySelector('#popup-status');
const majorHint = document.querySelector('#audit-major');
const savedAudit = document.querySelector('#saved-audit');
const helpLink = document.querySelector('#open-help');
let latestRead = 0;
let checkedMajor = null;
let majorTimer;

/** Checks the degree heading while the popup is open, including changes within MyPlan's audit page. */
async function refreshMajor(tabId, read) {
  let major = null;
  let hint;
  try {
    major = await getDarsMajor(tabId);
    hint = `${major} audit · Opens planner in a new tab`;
  } catch (error) {
    hint = error.message;
  }
  if (read !== latestRead) return;
  checkedMajor = major;
  importButton.disabled = !major;
  if (majorHint.textContent !== hint) majorHint.textContent = hint;
  majorHint.hidden = false;
  majorTimer = window.setTimeout(() => refreshMajor(tabId, read), 1500);
}

/** Describes the saved audit, including audits imported before metadata was recorded. */
function savedAuditLabel(info) {
  const importedAt = new Date(info?.importedAt);
  if (!info?.major || Number.isNaN(importedAt.getTime())) return 'Previously imported audit';
  const timestamp = importedAt.toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'});
  return `Imported · ${info.major} · ${timestamp}`;
}

/** Shows the actions available for the active tab and the saved audit. */
async function refreshActions() {
  const read = ++latestRead;
  window.clearTimeout(majorTimer);
  importButton.disabled = true;
  checkedMajor = null;
  try {
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    if (read !== latestRead) return;
    const currentUrl = tab?.url || '';
    const nextUrl = tab?.pendingUrl || currentUrl;
    const onDars = isDarsTab(tab);
    const onPlanner = isPlannerUrl(nextUrl);
    helpLink.hidden = nextUrl.split(/[?#]/, 1)[0] === HELP_URL;
    const saved = await chrome.storage.local.get(['importedDars', 'importedDarsInfo']);
    let onSavedPlanner = onPlanner;
    if (onPlanner) {
      const key = plannerTabKey(tab.id);
      const current = (await chrome.storage.session.get(key))[key];
      onSavedPlanner = !current || current.importId === importId(saved.importedDarsInfo);
    }
    if (read !== latestRead) return;
    const hasAudit = isImportedDars(saved.importedDars);

    importButton.hidden = !onDars;
    importButton.textContent = hasAudit ? 'Reimport DARS' : 'Import DARS';
    plannerButton.hidden = !hasAudit || onSavedPlanner;
    plannerButton.className = onDars ? 'secondary' : 'primary';
    darsButton.hidden = onDars;
    darsButton.className = hasAudit && !onSavedPlanner ? 'secondary' : 'primary';
    deleteButton.hidden = !hasAudit;
    savedAudit.hidden = !hasAudit;
    savedAudit.textContent = hasAudit ? savedAuditLabel(saved.importedDarsInfo) : '';
    majorHint.hidden = !onDars;
    actions.hidden = false;
    if (onDars) await refreshMajor(tab.id, read);
  } catch {
    if (read !== latestRead) return;
    actions.hidden = true;
    status.textContent = 'Unable to read the active page or saved audit. Reopen AllenPlan to try again.';
  }
}

/** Matches the planner page in the active tab. */
function isPlannerUrl(url) {
  return url?.split(/[?#]/, 1)[0] === PLANNER_URL;
}

/**
 * Disables the action group while an operation runs and reports errors in place.
 * @param {!HTMLButtonElement} button
 * @param {string} failureMessage
 * @param {function(): !Promise<*>} action
 */
function bindAction(button, failureMessage, action) {
  button.addEventListener('click', async () => {
    if (actions.hidden || actions.disabled || button.hidden || button.disabled) return;
    actions.disabled = true;
    status.textContent = '';
    try {
      await action();
    } catch (error) {
      status.textContent = `${failureMessage} ${error.message || 'Please try again.'}`;
    } finally {
      actions.disabled = false;
    }
  });
}

bindAction(importButton, 'Unable to import your degree audit.', async () => {
  const {audit, major} = await importDarsFromTab(checkedMajor);
  const {auditDeletionId} = await chrome.storage.local.get('auditDeletionId');
  const saved = {
    importedDars: audit,
    importedDarsInfo: {id: crypto.randomUUID(), major, importedAt: new Date().toISOString()},
  };
  await chrome.storage.local.set(saved);
  try {
    await createPlanner(PLANNER_URL, {...saved, auditDeletionId: auditDeletionId ?? null});
  } catch {
    status.textContent = 'Audit saved. Try opening the planner again.';
  }
});
bindAction(plannerButton, 'Unable to open the planner.', async () => {
  const saved = await chrome.storage.local.get(['importedDars', 'importedDarsInfo', 'auditDeletionId']);
  if (!isImportedDars(saved.importedDars)) throw new Error('Import a DARS audit first.');
  await openSavedPlanner(PLANNER_URL, saved);
});
bindAction(darsButton, 'Unable to open DARS.', () => chrome.tabs.create({url: DARS_ROOT + '#/degree'}));
bindAction(deleteButton, 'Unable to delete your degree audit.', async () => {
  await chrome.storage.local.set({importedDars: null, importedDarsInfo: null, auditDeletionId: crypto.randomUUID()});
  status.textContent = 'Imported audit deleted.';
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (Object.hasOwn(changes, 'importedDars') ||
      Object.hasOwn(changes, 'importedDarsInfo'))) refreshActions();
});
chrome.tabs.onUpdated.addListener((_id, change, tab) => {
  if (tab.active && (change.url || change.status)) refreshActions();
});
chrome.tabs.onActivated.addListener(refreshActions);
refreshActions();
