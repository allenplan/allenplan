chrome.runtime.onInstalled.addListener(({reason}) => {
  if (reason === 'install') {
    return chrome.tabs.create({url: chrome.runtime.getURL('pages/help.html') + '#first-install'});
  }
});
