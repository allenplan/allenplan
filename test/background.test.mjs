import assert from 'node:assert/strict';
import test from 'node:test';

test('Help opens on first install and stays closed on updates', async (t) => {
  let installed;
  let removed;
  const opened = [];
  globalThis.chrome = {
    runtime: {
      onInstalled: {addListener(listener) { installed = listener; }},
      getURL: (path) => `chrome-extension://test/${path}`,
    },
    storage: {session: {remove: t.mock.fn()}},
    tabs: {onRemoved: {addListener(listener) { removed = listener; }}, create: async ({url}) => { opened.push(url); }},
  };
  t.after(() => { delete globalThis.chrome; });
  await import('../extension/scripts/background.js');
  await installed({reason: 'install'});
  await installed({reason: 'update'});
  await installed({reason: 'chrome_update'});
  await removed(42);
  assert.deepEqual(chrome.storage.session.remove.mock.calls[0].arguments, ['plannerTab:42']);
  assert.deepEqual(opened, ['chrome-extension://test/pages/help.html#first-install']);
});
