chrome.runtime.onInstalled.addListener(({reason}) => {
  if (reason === 'install') {
    return chrome.tabs.create({url: chrome.runtime.getURL('pages/help.html') + '#first-install'});
  }
});

// Release the handoff even if the tab closes before the planner can read it.
chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove('plannerTab:' + tabId));
