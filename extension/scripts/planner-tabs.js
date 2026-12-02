/** The entry exists for the lifetime of the browser tab. */
export function plannerTabKey(tabId) {
  return 'plannerTab:' + tabId;
}

/** Identifies an import even when two audits have the same major or contents. */
export function importId(info) {
  return info?.id ?? info?.importedAt ?? null;
}

/** Hands this exact snapshot to the planner before its page starts loading. */
export async function createPlanner(url, snapshot) {
  const tab = await chrome.tabs.create({url: 'about:blank', active: false});
  try {
    await chrome.storage.session.set({[plannerTabKey(tab.id)]: {
      importId: importId(snapshot.importedDarsInfo), lastUsed: Date.now(), snapshot,
    }});
    return await chrome.tabs.update(tab.id, {url, active: true});
  } catch (error) {
    await chrome.tabs.remove(tab.id);
    throw error;
  }
}

/** Returns to the most recently used open planner for this import. */
export async function openSavedPlanner(url, snapshot) {
  const tabs = (await chrome.tabs.query({})).filter((tab) => (tab.pendingUrl || tab.url) === url);
  const entries = await chrome.storage.session.get(tabs.map((tab) => plannerTabKey(tab.id)));
  const entry = (tab) => entries[plannerTabKey(tab.id)];
  const matching = tabs.filter((tab) => entry(tab)?.importId === importId(snapshot.importedDarsInfo));
  matching.sort((a, b) => entry(b).lastUsed - entry(a).lastUsed);
  for (const tab of matching) {
    let activated;
    try {
      activated = await chrome.tabs.update(tab.id, {active: true});
    } catch (error) {
      if ((await chrome.tabs.query({})).some(({id}) => id === tab.id)) throw error;
      continue; // The tab closed between lookup and activation.
    }
    return chrome.windows.update(activated.windowId, {focused: true});
  }
  return createPlanner(url, snapshot);
}
