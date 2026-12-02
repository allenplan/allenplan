import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-01T12:00:00Z');
const REMOTE = 'https://allenplan-offerings.baden-schroeder.workers.dev/v1/offerings.json';
const bundled = JSON.parse(await fs.readFile(
    new URL('../extension/data/uw_cse_offerings.json', import.meta.url), 'utf8'));

/** Small valid payload that's easy to tell apart from the bundled copy. */
const remoteData = (year = '2027-2028') => ({
  schemaVersion: 1, year, sourceUrl: 'x', sourceLastModified: null,
  courses: [{code: 'CSE 311', title: 'Foundations I', tag: 'required', quarters: {
    Autumn: {status: 'offered', instructors: ['Weber'], sections: 2},
  }}],
});

let instance = 0;

/**
 * Loads a fresh copy of offerings.js with mocked chrome.storage and fetch.
 * @param {!Object} t Test context.
 * @param {{stored: (!Object|undefined), respond: (function(string, !Object): *)}} options
 *     respond returns {status, body, etag} or throws to simulate a network error.
 */
async function load(t, {stored, respond = () => ({status: 503})} = {}) {
  const originals = new Map(['chrome', 'fetch'].map((name) =>
    [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  t.after(() => {
    for (const [name, descriptor] of originals) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  t.mock.method(console, 'warn', () => {});
  const storage = stored ? {offerings: stored} : {};
  const requests = [];
  globalThis.chrome = {
    runtime: {getURL: (path) => `chrome-extension://test/${path}`},
    storage: {local: {
      get: async (key) => ({[key]: storage[key]}),
      set: async (values) => { Object.assign(storage, structuredClone(values)); },
    }},
  };
  globalThis.fetch = async (url, init = {}) => {
    requests.push({url, headers: init.headers ?? {}});
    if (url === 'chrome-extension://test/data/uw_cse_offerings.json') {
      return new Response(JSON.stringify(bundled));
    }
    const {status = 200, body, etag} = await respond(url, init);
    return new Response(status === 200 ? JSON.stringify(body) : null,
        {status, headers: etag ? {ETag: etag} : {}});
  };
  const module = await import(`../extension/scripts/offerings.js?test=${instance++}`);
  return {module, storage, requests, remote: () => requests.filter((r) => r.url === REMOTE)};
}

test('first use returns the bundled copy at once and caches the remote copy', async (t) => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const {module, storage, remote} = await load(t, {
    respond: async () => {
      await gate;
      return {body: remoteData(), etag: '"abc"'};
    },
  });
  const data = await module.getOfferings({now: NOW});
  assert.equal(data.year, bundled.year, 'did not wait for the network');
  assert.equal(remote().length, 1);

  release();
  assert.equal(await module.refreshOfferings({now: NOW}), 'updated', 'joins the in-flight refresh');
  assert.equal(remote().length, 1);
  assert.deepEqual(storage.offerings, {data: remoteData(), etag: '"abc"', fetchedAt: NOW});
  assert.equal((await module.getOfferings({now: NOW + 1000})).year, '2027-2028');
  assert.equal(remote().length, 1, 'fresh cache: no new request');
});

test('a fresh cache makes no request', async (t) => {
  const {module, requests} = await load(t, {
    stored: {data: remoteData(), etag: '"abc"', fetchedAt: NOW - DAY + 60_000},
  });
  assert.equal((await module.getOfferings({now: NOW})).year, '2027-2028');
  assert.equal(await module.refreshOfferings({now: NOW}), 'fresh');
  assert.deepEqual(requests, []);
});

test('a stale cache revalidates with If-None-Match, and 304 only bumps the timestamp', async (t) => {
  const stored = {data: remoteData(), etag: '"abc"', fetchedAt: NOW - DAY};
  const {module, storage, remote} = await load(t, {
    stored, respond: (_url, init) => {
      assert.equal(init.headers['If-None-Match'], '"abc"');
      assert.equal(init.cache, 'no-store');
      return {status: 304};
    },
  });
  assert.equal(await module.refreshOfferings({now: NOW}), 'not-modified');
  assert.equal(remote().length, 1);
  assert.deepEqual(storage.offerings, {...stored, fetchedAt: NOW});
});

test('force refreshes even when the cache is fresh', async (t) => {
  const {module, storage} = await load(t, {
    stored: {data: remoteData(), etag: '"abc"', fetchedAt: NOW},
    respond: () => ({body: remoteData('2028-2029'), etag: '"def"'}),
  });
  assert.equal(await module.refreshOfferings({force: true, now: NOW}), 'updated');
  assert.equal(storage.offerings.data.year, '2028-2029');
  assert.equal(storage.offerings.etag, '"def"');
});

test('errors and bad payloads keep the cached copy', async (t) => {
  const stored = {data: remoteData(), etag: '"abc"', fetchedAt: NOW - 2 * DAY};
  const cases = {
    'network error': () => {
      throw new TypeError('Failed to fetch');
    },
    'server error': () => ({status: 503}),
    'wrong schema': () => ({body: {schemaVersion: 2, year: 'x', courses: []}}),
    'html error page': () => ({body: '<html>'}),
  };
  for (const [name, respond] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const {module, storage} = await load(t, {stored: structuredClone(stored), respond});
      assert.equal(await module.refreshOfferings({now: NOW}), 'error');
      assert.deepEqual(storage.offerings, stored);
      assert.equal((await module.getOfferings({now: NOW})).year, '2027-2028');
    });
  }
});

test('a corrupt cache entry is ignored in favour of the bundled copy', async (t) => {
  const {module} = await load(t, {stored: {data: {nope: true}, fetchedAt: NOW}});
  assert.equal((await module.getOfferings({now: NOW})).year, bundled.year);
});

test('the bundled copy is valid offerings data', async (t) => {
  const {module} = await load(t);
  assert.ok(module.isOfferingsData(bundled));
  assert.ok(bundled.courses.length >= 60, `${bundled.courses.length} courses`);
  for (const code of ['CSE 311', 'CSE 332', 'CSE 351']) {
    assert.ok(bundled.courses.some((course) => course.code === code), code);
  }
});
