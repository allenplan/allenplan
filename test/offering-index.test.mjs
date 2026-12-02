import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';

import {OfferingIndex, isOfferingsData, parseQuarter} from '../extension/scripts/offering-index.js';

const data = {
  schemaVersion: 1, year: '2026-2027', sourceUrl: 'x', sourceLastModified: null,
  courses: [
    {code: 'CSE 311', title: 'Foundations I', tag: 'required', quarters: {
      Autumn: {status: 'offered', instructors: ['Weber'], sections: 2},
      Spring: {status: 'offered', instructors: [], sections: 1},
    }},
    {code: 'CSE 469', title: 'Architecture', tag: 'core', quarters: {
      Autumn: {status: 'joint', department: 'ECE'},
      Winter: {status: 'maybe'},
    }},
    {code: 'CSE 197W', title: 'Workshop', tag: null, quarters: {
      Autumn: {status: 'offered', instructors: ['Bricker'], sections: 1},
    }},
    {code: 'CSE 197Z', title: 'STARS', tag: null, quarters: {
      Autumn: {status: 'merged', mergedWith: 'CSE 197W'},
      Winter: {status: 'merged', mergedWith: 'CSE 197X'},
    }},
    {code: 'CSE 143', title: 'Old intro', tag: null, quarters: {
      Autumn: {status: 'offered', instructors: ['Reges'], sections: 1},
    }},
    {code: 'CSE 143X', title: 'Accelerated', tag: null, quarters: {
      Winter: {status: 'offered', instructors: ['Someone'], sections: 1},
    }},
  ],
};
const index = new OfferingIndex(data);

test('parseQuarter maps labels to academic years', () => {
  assert.deepEqual(parseQuarter('Autumn 2026'), {season: 'Autumn', academicYear: '2026-2027'});
  assert.deepEqual(parseQuarter('Winter 2027'), {season: 'Winter', academicYear: '2026-2027'});
  assert.deepEqual(parseQuarter('Spring 2027'), {season: 'Spring', academicYear: '2026-2027'});
  assert.deepEqual(parseQuarter('Spring'), {season: 'Spring', academicYear: null});
  assert.equal(parseQuarter('Summer 2027'), null);
});

test('covers only quarters in the published academic year (or with no year)', () => {
  assert.equal(index.covers('Autumn 2026'), true);
  assert.equal(index.covers('Spring 2027'), true);
  assert.equal(index.covers('Winter'), true);
  assert.equal(index.covers('Autumn 2027'), false);
  assert.equal(index.covers('Spring 2026'), false);
  assert.equal(index.covers('Summer 2027'), false);
});

test('get() returns what the results page shows for each status', () => {
  assert.deepEqual(index.get('CSE 311', 'Autumn 2026'), {status: 'offered', instructors: ['Weber']});
  assert.deepEqual(index.get('CSE 311', 'Spring 2027'), {status: 'offered', instructors: []});
  assert.equal(index.get('CSE 311', 'Winter 2027'), null);
  assert.deepEqual(index.get('CSE 469', 'Autumn 2026'), {status: 'joint', department: 'ECE'});
  assert.deepEqual(index.get('CSE 469', 'Winter 2027'), {status: 'maybe'});
  assert.equal(index.get('CSE 999', 'Autumn 2026'), null);
  assert.equal(index.get('CSE 311', 'Autumn 2027'), null, 'uncovered quarter');
});

test('topic variants count for the base code, but an exact code wins', () => {
  // CSE 197 has no exact entry, so its variants are combined. Merged ones don't count.
  assert.deepEqual(index.get('CSE 197', 'Autumn 2026'), {status: 'offered', instructors: ['Bricker']});
  assert.equal(index.get('CSE 197', 'Winter 2027'), null);
  // CSE 143 has an exact entry, so 143X (Winter only) is ignored.
  assert.equal(index.get('CSE 143', 'Winter 2027'), null);
  assert.deepEqual(index.get('CSE 143X', 'Winter 2027'), {status: 'offered', instructors: ['Someone']});
});

test('isOffered() never restricts quarters the schedule does not cover', () => {
  assert.equal(index.isOffered('CSE 311', 'Autumn 2026'), true);
  assert.equal(index.isOffered('CSE 311', 'Winter 2027'), false);
  assert.equal(index.isOffered('CSE 469', 'Winter 2027'), true, 'maybe counts as offered');
  assert.equal(index.isOffered('CSE 999', 'Autumn 2026'), false);
  assert.equal(index.isOffered('CSE 999', 'Autumn 2027'), true);
});

test('courses from other departments are never restricted', () => {
  // The CSE teaching schedule doesn't list E E or SOC courses, so it can't rule them out.
  for (const code of ['E E 205', 'SOC 225', 'MATH 126']) {
    assert.equal(index.isOffered(code, 'Winter 2027'), true, code);
    assert.equal(index.get(code, 'Winter 2027'), null, code);
  }
});

test('missing or invalid data gives an index that restricts nothing', () => {
  for (const bad of [null, undefined, [], {schemaVersion: 2}, {...data, courses: []}]) {
    const empty = new OfferingIndex(bad);
    assert.equal(empty.year, null);
    assert.equal(empty.covers('Autumn 2026'), false);
    assert.equal(empty.isOffered('CSE 311', 'Winter 2027'), true);
    assert.equal(empty.get('CSE 311', 'Autumn 2026'), null);
  }
  assert.equal(isOfferingsData(data), true);
});

test('the bundled offerings cover the core courses', async () => {
  const bundled = JSON.parse(await fs.readFile(
      new URL('../extension/data/uw_cse_offerings.json', import.meta.url), 'utf8'));
  const real = new OfferingIndex(bundled);
  const autumn = `Autumn ${bundled.year.slice(0, 4)}`;
  for (const code of ['CSE 311', 'CSE 332', 'CSE 351']) {
    assert.equal(real.get(code, autumn)?.status, 'offered', code);
  }
});
