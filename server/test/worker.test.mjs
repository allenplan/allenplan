import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {test} from 'node:test';

import {teachingUrl} from '../src/offerings.js';
import {DATA_KEY, STATUS_KEY, refresh} from '../src/refresh.js';
import {handleRequest} from '../src/serve.js';
import {parseTeachingResponse} from '../src/parse-html.js';

const html = await fs.readFile(
    new URL('./fixtures/teaching2026-2027.html', import.meta.url), 'utf8');
const NOW = new Date('2026-11-24T13:00:00Z');
const URL_2026 = teachingUrl('2026-2027');
const URL_2027 = teachingUrl('2027-2028');
const ETAG = '"41cda-6610a6b9396d1"';
const LAST_MODIFIED = 'Tue, 24 Nov 2026 19:07:22 GMT';

/** In-memory stand-in for a Workers KV namespace that counts writes. */
function fakeKv() {
  const store = new Map();
  return {
    store,
    writes: [],
    async get(key, options) {
      const entry = store.get(key);
      if (!entry) return null;
      return options?.type === 'json' ? JSON.parse(entry.value) : entry.value;
    },
    async getWithMetadata(key) {
      const entry = store.get(key);
      return entry ? {value: entry.value, metadata: entry.metadata} : {value: null, metadata: null};
    },
    async put(key, value, options) {
      this.writes.push(key);
      store.set(key, {value, metadata: options?.metadata ?? null});
    },
  };
}

/**
 * Fake UW server: serves the fixture for 2026-2027 with ETag support, 404 otherwise.
 * @param {{pages: (!Object<string, string>|undefined)}=} options
 */
function fakeFetch({pages = {[URL_2026]: html}} = {}) {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({url, method: init.method ?? 'GET', headers: init.headers ?? {}});
    const page = pages[url];
    if (page === undefined) return new Response('Not found', {status: 404});
    if (init.headers?.['If-None-Match'] === ETAG) return new Response(null, {status: 304});
    const headers = {'ETag': ETAG, 'Last-Modified': LAST_MODIFIED};
    return new Response(init.method === 'HEAD' ? null : page, {status: 200, headers});
  };
  fn.calls = calls;
  return fn;
}

test('first run fetches, parses and stores the offerings with the source validators', async () => {
  const kv = fakeKv();
  const fetch = fakeFetch();
  const status = await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW});

  assert.equal(status.result, 'updated');
  assert.equal(status.year, '2026-2027');
  assert.deepEqual(fetch.calls.map((c) => `${c.method} ${c.url}`),
      [`HEAD ${URL_2027}`, `GET ${URL_2026}`]);
  assert.equal(fetch.calls[1].headers['User-Agent'], 'AllenPlan-offerings/1.0');

  const {value, metadata} = await kv.getWithMetadata(DATA_KEY);
  const data = JSON.parse(value);
  assert.equal(data.year, '2026-2027');
  assert.equal(data.sourceLastModified, '2026-11-24T19:07:22.000Z');
  assert.ok(data.courses.length > 100);
  assert.equal(metadata.etag, ETAG);
  assert.equal(metadata.hash, status.hash);
  assert.ok(value.length < 30_000, `payload is ${value.length} bytes`);
});

test('second run sends If-None-Match, gets a 304 and does not rewrite the data', async () => {
  const kv = fakeKv();
  const fetch = fakeFetch();
  await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW});
  const first = kv.store.get(DATA_KEY);
  let parsed = false;
  const status = await refresh({
    kv, fetch, now: NOW,
    parse: () => {
      parsed = true;
    },
  });

  assert.equal(status.result, 'not-modified');
  assert.equal(parsed, false);
  assert.equal(fetch.calls.at(-1).headers['If-None-Match'], ETAG);
  assert.equal(kv.store.get(DATA_KEY), first);
  assert.deepEqual(kv.writes, [DATA_KEY, STATUS_KEY, STATUS_KEY]);
});

test('a broken page records an error and keeps the last good data', async () => {
  const kv = fakeKv();
  await refresh({kv, fetch: fakeFetch(), parse: parseTeachingResponse, now: NOW});
  const good = kv.store.get(DATA_KEY);

  const redesigned = '<html><table><tr><td>2026-2027</td><td>Autumn</td><td>Winter</td>' +
      '<td>Spring</td><td>Title</td></tr><tr><td>311</td><td>Weber</td></tr></table></html>';
  // A fresh page (different ETag) so the conditional GET doesn't short-circuit.
  const fetch = async (url, init) => url === URL_2026 ?
    new Response(redesigned, {headers: {ETag: '"new"'}}) :
    new Response(null, {status: 404});
  const status = await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW});

  assert.equal(status.result, 'error');
  assert.match(status.error, /Validation failed: only 1 courses/);
  assert.equal(kv.store.get(DATA_KEY), good);
  assert.equal(JSON.parse(kv.store.get(STATUS_KEY).value).result, 'error');
});

test('switches to next year\'s page once it exists', async () => {
  const kv = fakeKv();
  const nextYearHtml = html.replaceAll('2026-2027', '2027-2028');
  const fetch = fakeFetch({pages: {[URL_2026]: html, [URL_2027]: nextYearHtml}});
  const status = await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW});

  assert.equal(status.result, 'updated');
  assert.equal(status.year, '2027-2028');
  assert.equal(fetch.calls.at(-1).url, URL_2027);
});

test('network failures are reported, not thrown', async () => {
  const kv = fakeKv();
  const fetch = async () => {
    throw new Error('connection reset');
  };
  const status = await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW});
  assert.equal(status.result, 'error');
  assert.match(status.error, /connection reset/);
});

/** @return {!Promise<{kv: !Object, env: !Object}>} env with one refresh stored. */
async function seededEnv() {
  const kv = fakeKv();
  await refresh({kv, fetch: fakeFetch(), parse: parseTeachingResponse, now: NOW});
  return {kv, env: {OFFERINGS: kv, REFRESH_TOKEN: 'secret-token'}};
}
const noRefresh = {runRefresh: () => assert.fail('refresh should not run')};
const request = (path, init) => new Request(`https://worker.example${path}`, init);

test('GET /v1/offerings.json serves cached data with ETag and CORS, then 304s', async () => {
  const {kv, env} = await seededEnv();
  const response = await handleRequest(request('/v1/offerings.json'), env, noRefresh);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  const etag = response.headers.get('ETag');
  assert.equal(etag, `"${kv.store.get(DATA_KEY).metadata.hash}"`);
  assert.equal((await response.json()).year, '2026-2027');

  const revalidated = await handleRequest(
      request('/v1/offerings.json', {headers: {'If-None-Match': etag}}), env, noRefresh);
  assert.equal(revalidated.status, 304);
  assert.equal(await revalidated.text(), '');
});

test('GET /v1/offerings.json returns 503 before the first refresh', async () => {
  const env = {OFFERINGS: fakeKv()};
  const response = await handleRequest(request('/v1/offerings.json'), env, noRefresh);
  assert.equal(response.status, 503);
});

test('GET /v1/status reports the last run without the stored body', async () => {
  const {env} = await seededEnv();
  env.OFFERINGS.getWithMetadata = async (key) => {
    const entry = env.OFFERINGS.store.get(key);
    if (!entry) return {value: null, metadata: null};
    return {value: new Response(entry.value).body, metadata: entry.metadata};
  };
  const body = await (await handleRequest(request('/v1/status'), env, noRefresh)).json();
  assert.equal(body.lastRun.result, 'updated');
  assert.equal(body.stored.year, '2026-2027');
  assert.equal(body.stored.etag, undefined);
});

test('POST /v1/refresh requires the bearer token', async () => {
  const {env} = await seededEnv();
  const denied = await handleRequest(
      request('/v1/refresh', {method: 'POST', headers: {Authorization: 'Bearer nope'}}),
      env, noRefresh);
  assert.equal(denied.status, 401);

  let ran = false;
  const allowed = await handleRequest(
      request('/v1/refresh', {method: 'POST', headers: {Authorization: 'Bearer secret-token'}}),
      env, {runRefresh: async () => (ran = true, {result: 'not-modified'})});
  assert.equal(allowed.status, 200);
  assert.equal(ran, true);
});

test('OPTIONS preflight and unknown routes', async () => {
  const {env} = await seededEnv();
  const preflight = await handleRequest(request('/v1/offerings.json', {method: 'OPTIONS'}),
      env, noRefresh);
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('Access-Control-Allow-Headers'), /If-None-Match/);
  assert.equal((await handleRequest(request('/nope'), env, noRefresh)).status, 404);
});

test('a new parser version or force=true skips the conditional GET and re-parses', async () => {
  const kv = fakeKv();
  const fetch = fakeFetch();
  await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW});

  const forced = await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW, force: true});
  assert.equal(forced.result, 'unchanged');
  assert.equal(fetch.calls.at(-1).headers['If-None-Match'], undefined);

  const entry = kv.store.get(DATA_KEY);
  entry.metadata = {...entry.metadata, parserVersion: 0};
  const upgraded = await refresh({kv, fetch, parse: parseTeachingResponse, now: NOW});
  assert.equal(upgraded.result, 'unchanged');
  assert.equal(fetch.calls.at(-1).headers['If-None-Match'], undefined);
  assert.equal(kv.store.get(DATA_KEY).metadata.parserVersion, 1);
});

test('POST /v1/refresh?force=1 passes force through', async () => {
  const {env} = await seededEnv();
  let received;
  await handleRequest(
      request('/v1/refresh?force=1', {method: 'POST', headers: {Authorization: 'Bearer secret-token'}}),
      env, {runRefresh: async (force) => (received = force, {})});
  assert.equal(received, true);
});
