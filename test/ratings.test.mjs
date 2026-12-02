import assert from 'node:assert/strict';
import test from 'node:test';

import {groupSchedule} from '../extension/scripts/schedule.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const RATINGS_URL = 'https://allenplan-offerings.baden-schroeder.workers.dev/v1/ratings.json';
// Made-up professors.
const data = {
  schemaVersion: 1, source: 'RateMyProfessors', instructors: {
    'Weber': {name: 'Ada Weber', rmpId: 101, rating: 4.1, count: 54},
    'R. Anderson': {name: 'Ruth Anderson', rmpId: 102, rating: 3.5, count: 1},
    'Newcomer': {name: 'Nia Newcomer', rmpId: 103, rating: 0, count: 0},
    'Broken': {name: 'Bad Data', rmpId: 'x', rating: 9, count: -1},
  },
};

let instance = 0;

/** Loads a fresh ratings.js with mocked chrome.storage and fetch. */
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
  const storage = stored ? {instructorRatings: stored} : {};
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
    const {status = 200, body, etag} = await respond(url, init);
    return new Response(status === 200 ? JSON.stringify(body) : null,
        {status, headers: etag ? {ETag: etag} : {}});
  };
  const module = await import(`../extension/scripts/ratings.js?test=${instance++}`);
  return {module, storage, requests};
}

test('first use returns no ratings at once and caches the download', async (t) => {
  const {module, storage, requests} = await load(t, {respond: () => ({body: data, etag: '"r1"'})});
  assert.equal(await module.getRatings({now: NOW}), null, 'nothing bundled, no waiting');
  assert.equal(await module.refreshRatings({now: NOW}), 'updated');
  assert.deepEqual(requests.map((r) => r.url), [RATINGS_URL]);
  assert.deepEqual(storage.instructorRatings, {data, etag: '"r1"', fetchedAt: NOW});
  assert.equal((await module.getRatings({now: NOW + 1000})).instructors.Weber.count, 54);
});

test('a stale cache revalidates, and bad responses keep the cached copy', async (t) => {
  const stored = {data, etag: '"r1"', fetchedAt: NOW - 2 * 24 * 60 * 60 * 1000};
  const {module, storage} = await load(t, {
    stored: structuredClone(stored),
    respond: (_url, init) => (init.headers['If-None-Match'] === '"r1"' ?
      {body: {schemaVersion: 1, source: 'Somewhere else', instructors: {}}} : {status: 304}),
  });
  assert.equal(await module.refreshRatings({now: NOW}), 'error');
  assert.deepEqual(storage.instructorRatings, stored);
});

test('isRatingsData and cleanRating accept only well-formed data', async (t) => {
  const {module} = await load(t);
  assert.equal(module.isRatingsData(data), true);
  for (const bad of [null, {...data, schemaVersion: 2}, {...data, source: 'x'}, {...data, instructors: []}]) {
    assert.equal(module.isRatingsData(bad), false);
  }
  assert.deepEqual(module.cleanRating(data.instructors.Weber),
      {name: 'Ada Weber', rmpId: 101, rating: 4.1, count: 54});
  assert.equal(module.cleanRating(data.instructors.Broken), null);
  assert.equal(module.cleanRating({rmpId: 5, rating: 4, count: 1.5}), null);
  assert.equal(module.profileUrl(101), 'https://www.ratemyprofessors.com/professor/101');
});

test('attachInstructorRatings adds ratings only for rated instructors', async (t) => {
  const {module} = await load(t);
  const courses = [
    {code: 'CSE 311', offering: {status: 'offered', instructors: ['Weber', 'Unknown']}},
    {code: 'CSE 332', offering: {status: 'offered', instructors: ['Unknown', 'Broken']}},
    {code: 'CSE 469', offering: {status: 'joint', department: 'ECE'}},
    {code: '', title: 'Writing placeholder', isPlaceholder: true},
  ];
  const before = structuredClone(courses);
  const result = module.attachInstructorRatings(courses, data);
  assert.deepEqual(result[0].offering.ratings,
      {Weber: {name: 'Ada Weber', rmpId: 101, rating: 4.1, count: 54}});
  assert.equal(result[1], courses[1], 'no valid rating: unchanged');
  assert.equal(result[2], courses[2]);
  assert.equal(result[3], courses[3]);
  assert.deepEqual(courses, before, 'inputs are not changed');
  assert.equal(module.attachInstructorRatings(courses, null), courses);
});

test('groupSchedule keeps only valid ratings for listed instructors', () => {
  const [group] = groupSchedule([{
    quarter: 'Autumn', code: 'CSE 311', offering: {
      status: 'offered', instructors: ['Weber', 'Newcomer'],
      ratings: {
        'Weber': {name: 'Ada Weber', rmpId: 101, rating: 4.1, count: 54, extra: 'x'},
        'Newcomer': {rmpId: 'javascript:alert(1)', rating: 1, count: 1},
        'Not listed': {name: 'X', rmpId: 7, rating: 5, count: 9},
      },
    },
  }]);
  assert.deepEqual(group.courses[0].offering, {
    status: 'offered', instructors: ['Weber', 'Newcomer'],
    ratings: {Weber: {name: 'Ada Weber', rmpId: 101, rating: 4.1, count: 54}},
  });
});
