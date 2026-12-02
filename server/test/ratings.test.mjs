import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  instructorNames, matchInstructors, parseScheduleName, ratingsPayload, toRating, validateRatings,
} from '../src/ratings.js';
import {RATINGS_CRON, RATINGS_KEY, RATINGS_STATUS_KEY, refreshRatings} from '../src/ratings-refresh.js';
import {DATA_KEY} from '../src/refresh.js';
import {RMP_GRAPHQL_URL, fetchDepartmentTeachers, fetchTeachersById, globalId} from '../src/rmp-client.js';
import {handleRequest} from '../src/serve.js';

// Made-up professors; no real RMP data in the repo.
let nextId = 1000;
const teacher = (firstName, lastName, avgRating = 4, numRatings = 10, department = 'Computer Science') =>
  ({legacyId: nextId++, firstName, lastName, department, avgRating, numRatings});

test('instructorNames collects unique names from every quarter', () => {
  const offerings = {courses: [
    {code: 'CSE 311', quarters: {Autumn: {status: 'offered', instructors: ['Weber', 'Weber']},
      Winter: {status: 'joint', department: 'ECE'}}},
    {code: 'CSE 332', quarters: {Spring: {status: 'offered', instructors: [' R. Anderson ', '']}}},
    {code: 'CSE 999', quarters: {}},
  ]};
  assert.deepEqual(instructorNames(offerings), ['R. Anderson', 'Weber']);
  assert.deepEqual(instructorNames(null), []);
});

test('parseScheduleName splits initials from surnames', () => {
  assert.deepEqual(parseScheduleName('Weber'), {initial: null, surname: 'Weber'});
  assert.deepEqual(parseScheduleName('R. Anderson'), {initial: 'R', surname: 'Anderson'});
  assert.deepEqual(parseScheduleName('Sh. Wang'), {initial: 'Sh', surname: 'Wang'});
  assert.deepEqual(parseScheduleName('Kessler Faulkner'), {initial: null, surname: 'Kessler Faulkner'});
});

test('toRating keeps rating and count, and has no score without ratings', () => {
  const rated = teacher('Ada', 'Lovelace', 4.26, 31);
  assert.deepEqual(toRating(rated), {name: 'Ada Lovelace', rmpId: rated.legacyId, rating: 4.3, count: 31});
  assert.deepEqual(toRating(teacher('New', 'Person', 0, 0)).rating, 0);
});

test('matchInstructors only matches when exactly one person fits', () => {
  const ada = teacher('Ada', 'Lovelace');
  const ruth = teacher('Ruth', 'Anderson', 4.5, 60);
  const richard = teacher('Richard', 'Anderson', 3.9, 5);
  const tim = teacher('Tim', 'Anderson');
  const shWang = teacher('Shannon', 'Wang');
  const stWang = teacher('Stella', 'Wang');
  const grace1 = teacher('Grace', 'Hopper', 4, 3);
  const grace2 = teacher('Grace', 'Hopper', 4.8, 40); // Duplicate profile with more ratings.
  const kf = teacher('Kay', 'Kessler Faulkner');
  const accent = teacher('José', 'Núñez');
  const tier1 = [ada, ruth, richard, tim, shWang, stWang, grace1, grace2, kf, accent];
  const {instructors, unmatched, ambiguous} = matchInstructors(
      ['Lovelace', 'R. Anderson', 'T. Anderson', 'Sh. Wang', 'Wang', 'Hopper', 'Kessler Faulkner',
        'Nunez', 'Nobody'],
      [tier1]);
  assert.deepEqual(Object.keys(instructors).sort(),
      ['Hopper', 'Kessler Faulkner', 'Lovelace', 'Nunez', 'Sh. Wang', 'T. Anderson']);
  assert.equal(instructors['Hopper'].rmpId, grace2.legacyId, 'duplicate profiles: most ratings wins');
  assert.equal(instructors['Sh. Wang'].rmpId, shWang.legacyId, 'two-letter initial');
  assert.deepEqual(unmatched, ['R. Anderson', 'Wang', 'Nobody']);
  assert.deepEqual(Object.keys(ambiguous), ['R. Anderson', 'Wang']);
  assert.match(ambiguous['R. Anderson'][0], /^Ruth Anderson \(\d+\)$/);
});

test('matchInstructors prefers the first department tier and falls back to later ones', () => {
  const csPatel = teacher('Shwetak', 'Patel', 4, 4, 'Computer Engineering');
  const infoPatel = teacher('Sam', 'Patel', 3, 0, 'Information Science');
  const engMaas = teacher('Ryan', 'Maas', 4, 34, 'Engineering');
  const {instructors, unmatched} = matchInstructors(['Patel', 'Maas'], [[csPatel], [infoPatel, engMaas]]);
  assert.equal(instructors['Patel'].rmpId, csPatel.legacyId, 'tier 1 match stops the search');
  assert.equal(instructors['Maas'].rmpId, engMaas.legacyId, 'not in tier 1, unique in tier 2');
  assert.deepEqual(unmatched, []);
});

test('overrides win: an ID maps a name, null marks "no RMP profile"', () => {
  const ruth = teacher('Ruth', 'Anderson');
  const richard = teacher('Richard', 'Anderson');
  const elsewhere = teacher('Mo', 'Elsewhere', 3.5, 8, 'Mathematics');
  const {instructors, unmatched, ambiguous} = matchInstructors(
      ['R. Anderson', 'Nobody', 'Elsewhere', 'Gone'],
      [[ruth, richard]],
      {'R. Anderson': ruth.legacyId, 'Nobody': null, 'Elsewhere': elsewhere.legacyId, 'Gone': 1},
      [elsewhere]);
  assert.equal(instructors['R. Anderson'].name, 'Ruth Anderson');
  assert.equal(instructors['Elsewhere'].name, 'Mo Elsewhere');
  assert.deepEqual(unmatched, ['Gone'], 'an override whose profile is missing stays unmatched');
  assert.deepEqual(ambiguous, {});
});

test('validateRatings rejects suspiciously small results', () => {
  const names = Array.from({length: 50}, (_, i) => `Name${i}`);
  const half = Object.fromEntries(names.slice(0, 25).map((n) => [n, {}]));
  assert.deepEqual(validateRatings(names, half, 200), []);
  assert.match(validateRatings(names, {}, 200).join(), /only 0 of 50 instructors matched/);
  assert.match(validateRatings(names, half, 3).join(), /only 3 Computer Science teachers/);
  assert.match(validateRatings(['A'], {A: {}}, 200).join(), /only 1 instructor names/);
});

test('ratingsPayload is sorted and labelled with its source', () => {
  assert.deepEqual(ratingsPayload({b: {count: 1}, a: {count: 2}}), {
    schemaVersion: 1, source: 'RateMyProfessors', instructors: {a: {count: 2}, b: {count: 1}},
  });
});

/**
 * Fake RMP GraphQL endpoint serving made-up teachers per department ID, in
 * pages of `pageSize`, and by-ID lookups.
 */
function fakeRmp({departments = {}, byId = [], pageSize = Infinity, fail = null} = {}) {
  const calls = [];
  const fn = async (url, init) => {
    assert.equal(url, RMP_GRAPHQL_URL);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, 'Basic dGVzdDp0ZXN0');
    const {query, variables} = JSON.parse(init.body);
    calls.push({query, variables});
    if (fail) return fail();
    if (query.includes('AllenPlanTeachers')) {
      const data = {};
      [...query.matchAll(/(t\d+): node\(id: "([^"]+)"\)/g)].forEach(([, alias, id]) => {
        data[alias] = byId.find((t) => globalId('Teacher', t.legacyId) === id) ?? null;
      });
      return Response.json({data});
    }
    const id = Number(atob(variables.q.departmentID).split('-')[1]);
    assert.equal(variables.q.schoolID, globalId('School', 1530));
    const all = departments[id] ?? [];
    const start = variables.after ? Number(variables.after) : 0;
    const end = Math.min(start + Math.min(pageSize, variables.first), all.length);
    return Response.json({data: {newSearch: {teachers: {
      pageInfo: {hasNextPage: end < all.length, endCursor: String(end)},
      edges: all.slice(start, end).map((node) => ({node})),
    }}}});
  };
  fn.calls = calls;
  return fn;
}
const client = (fetch) => ({fetch, userAgent: 'test-agent'});

test('fetchDepartmentTeachers follows pages and sends the school and department', async () => {
  const many = Array.from({length: 5}, (_, i) => teacher(`F${i}`, `L${i}`));
  const fetch = fakeRmp({departments: {11: many}, pageSize: 2});
  const result = await fetchDepartmentTeachers(client(fetch), {departmentId: 11, pageSize: 2});
  assert.deepEqual(result.map((t) => t.lastName), ['L0', 'L1', 'L2', 'L3', 'L4']);
  assert.equal(fetch.calls.length, 3);
  assert.equal(fetch.calls[0].variables.q.departmentID, globalId('Department', 11));
  assert.equal(fetch.calls[1].variables.after, '2');
});

test('fetchTeachersById makes one request and skips unknown IDs', async () => {
  const known = teacher('Mo', 'Elsewhere');
  const fetch = fakeRmp({byId: [known]});
  const result = await fetchTeachersById(client(fetch), [known.legacyId, 999999, known.legacyId, -1]);
  assert.deepEqual(result, [known]);
  assert.equal(fetch.calls.length, 1);
  assert.deepEqual(await fetchTeachersById(client(fetch), []), []);
  assert.equal(fetch.calls.length, 1, 'no request when there is nothing to look up');
});

test('RMP errors are thrown, not swallowed', async () => {
  const http = fakeRmp({fail: () => new Response('nope', {status: 403})});
  await assert.rejects(fetchDepartmentTeachers(client(http), {departmentId: 11}), /returned 403/);
  const gql = fakeRmp({fail: () => Response.json({errors: [{message: 'bad query'}]})});
  await assert.rejects(fetchDepartmentTeachers(client(gql), {departmentId: 11}), /bad query/);
});

/** In-memory KV with the subset of the Workers KV API the code uses. */
function fakeKv(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, {value: v, metadata: null}]));
  return {
    store,
    writes: [],
    async get(key, options) {
      const entry = store.get(key);
      if (!entry) return null;
      return options?.type === 'json' ? JSON.parse(entry.value) : entry.value;
    },
    async getWithMetadata(key, options) {
      const entry = store.get(key);
      if (!entry) return {value: null, metadata: null};
      const value = options?.type === 'stream' ? new Response(entry.value).body : entry.value;
      return {value, metadata: entry.metadata};
    },
    async put(key, value, options) {
      this.writes.push(key);
      store.set(key, {value, metadata: options?.metadata ?? null});
    },
  };
}

/** Letters-only surnames (the matcher ignores digits): Surnameaa, Surnameab, ... */
const surname = (i) => `Surname${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}`;

/** Stored offerings with `count` instructors named surname(0)..surname(count - 1). */
function storedOfferings(count) {
  const instructors = Array.from({length: count}, (_, i) => surname(i));
  return JSON.stringify({schemaVersion: 1, year: '2026-2027', courses: [
    {code: 'CSE 311', quarters: {Autumn: {status: 'offered', instructors, sections: count}}},
  ]});
}
const csTeachers = Array.from({length: 60}, (_, i) => teacher(`First${i}`, surname(i), 4, i));
const NOW = new Date('2026-12-07T14:00:00Z');

test('refreshRatings matches stored instructors and writes only when ratings change', async () => {
  const kv = fakeKv({[DATA_KEY]: storedOfferings(30)});
  const fetch = fakeRmp({departments: {11: csTeachers}});
  const first = await refreshRatings({kv, fetch, now: NOW});
  assert.equal(first.result, 'updated');
  assert.equal(first.names, 30);
  assert.equal(first.matched, 30);
  assert.equal(fetch.calls.length, 4, 'one request per department, none for overrides');
  const body = JSON.parse(kv.store.get(RATINGS_KEY).value);
  assert.equal(body.source, 'RateMyProfessors');
  assert.deepEqual(body.instructors[surname(3)], {name: `First3 ${surname(3)}`,
    rmpId: csTeachers[3].legacyId, rating: 4, count: 3});
  assert.equal(body.instructors[surname(0)].rating, 0, 'no ratings yet');

  const second = await refreshRatings({kv, fetch, now: NOW});
  assert.equal(second.result, 'unchanged');
  assert.deepEqual(kv.writes, [RATINGS_KEY, RATINGS_STATUS_KEY, RATINGS_STATUS_KEY]);
});

test('refreshRatings keeps the last good ratings when a run looks wrong or fails', async () => {
  const kv = fakeKv({[DATA_KEY]: storedOfferings(30)});
  await refreshRatings({kv, fetch: fakeRmp({departments: {11: csTeachers}}), now: NOW});
  const good = kv.store.get(RATINGS_KEY);

  const empty = await refreshRatings({kv, fetch: fakeRmp({departments: {11: []}}), now: NOW});
  assert.equal(empty.result, 'error');
  assert.match(empty.error, /Validation failed: .*only 0 Computer Science teachers/);
  const down = await refreshRatings({
    kv, fetch: fakeRmp({fail: () => new Response(null, {status: 503})}), now: NOW,
  });
  assert.match(down.error, /returned 503/);
  assert.equal(kv.store.get(RATINGS_KEY), good);
  assert.equal(JSON.parse(kv.store.get(RATINGS_STATUS_KEY).value).result, 'error');
});

test('refreshRatings needs offerings first, and fetches overrides outside the departments', async () => {
  const none = await refreshRatings({kv: fakeKv(), fetch: fakeRmp(), now: NOW});
  assert.match(none.error, /No offerings stored yet/);

  const elsewhere = teacher('Mo', 'Elsewhere', 3.5, 8, 'Mathematics');
  const fetch = fakeRmp({departments: {11: csTeachers}, byId: [elsewhere]});
  const kv = fakeKv({[DATA_KEY]: storedOfferings(30)});
  const status = await refreshRatings({
    kv, fetch, now: NOW, overrides: {[surname(1)]: elsewhere.legacyId, [surname(2)]: null},
  });
  assert.equal(fetch.calls.length, 5);
  assert.equal(status.matched, 29);
  const {instructors} = JSON.parse(kv.store.get(RATINGS_KEY).value);
  assert.equal(instructors[surname(1)].name, 'Mo Elsewhere');
  assert.equal(instructors[surname(2)], undefined);
});

test('ratings cron is a weekly Monday schedule listed in wrangler.toml', async () => {
  const fs = await import('node:fs/promises');
  const toml = await fs.readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.equal(RATINGS_CRON, '0 14 * * 1');
  assert.ok(toml.includes(`"${RATINGS_CRON}"`));
});

const request = (path, init) => new Request(`https://worker.example${path}`, init);
const noRefresh = {
  runRefresh: () => assert.fail('offerings refresh should not run'),
  runRatingsRefresh: () => assert.fail('ratings refresh should not run'),
};

test('GET /v1/ratings.json serves stored ratings with ETag, 304s and CORS', async () => {
  const env = {OFFERINGS: fakeKv({[DATA_KEY]: storedOfferings(30)})};
  assert.equal((await handleRequest(request('/v1/ratings.json'), env, noRefresh)).status, 503);
  await refreshRatings({kv: env.OFFERINGS, fetch: fakeRmp({departments: {11: csTeachers}}), now: NOW});

  const response = await handleRequest(request('/v1/ratings.json'), env, noRefresh);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await response.json()).instructors[surname(5)].count, 5);
  const etag = response.headers.get('ETag');
  const revalidated = await handleRequest(
      request('/v1/ratings.json', {headers: {'If-None-Match': etag}}), env, noRefresh);
  assert.equal(revalidated.status, 304);
});

test('GET /v1/status reports the ratings job next to the offerings job', async () => {
  const env = {OFFERINGS: fakeKv({[DATA_KEY]: storedOfferings(30)})};
  await refreshRatings({kv: env.OFFERINGS, fetch: fakeRmp({departments: {11: csTeachers}}), now: NOW});
  const body = await (await handleRequest(request('/v1/status'), env, noRefresh)).json();
  assert.equal(body.ratings.lastRun.result, 'updated');
  assert.deepEqual(body.ratings.lastRun.unmatched, []);
  assert.ok(body.ratings.stored.hash);
  assert.ok('lastRun' in body && 'stored' in body, 'offerings fields are unchanged');
});

test('POST /v1/refresh?target=ratings runs the ratings job, with the token', async () => {
  const env = {OFFERINGS: fakeKv(), REFRESH_TOKEN: 'secret-token'};
  const auth = {Authorization: 'Bearer secret-token'};
  let ran = 0;
  const actions = {...noRefresh, runRatingsRefresh: async () => (ran++, {result: 'updated'})};
  const denied = await handleRequest(request('/v1/refresh?target=ratings', {method: 'POST'}), env, actions);
  assert.equal(denied.status, 401);
  const ok = await handleRequest(
      request('/v1/refresh?target=ratings', {method: 'POST', headers: auth}), env, actions);
  assert.equal(ok.status, 200);
  assert.equal(ran, 1);
  const bad = await handleRequest(
      request('/v1/refresh?target=nope', {method: 'POST', headers: auth}), env, actions);
  assert.equal(bad.status, 400);
});

test('reviewed overrides resolve both names that are ambiguous on RMP', async () => {
  const {INSTRUCTOR_OVERRIDES} = await import('../src/instructor-overrides.js');
  assert.equal(INSTRUCTOR_OVERRIDES['R. Anderson'], 1356337);
  assert.equal(INSTRUCTOR_OVERRIDES['Champion'], 2380331);
  for (const id of Object.values(INSTRUCTOR_OVERRIDES)) {
    assert.ok(id === null || (Number.isInteger(id) && id > 0));
  }
});
