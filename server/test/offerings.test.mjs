import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {test} from 'node:test';

import {
  academicYear, cleanText, parseQuarterCell, rowsToOfferings, shiftYear, teachingUrl,
  validateOfferings,
} from '../src/offerings.js';
import {parseTeachingResponse} from '../src/parse-html.js';

const html = await fs.readFile(
    new URL('./fixtures/teaching2026-2027.html', import.meta.url), 'utf8');
/**
 * Serves text as a byte stream in fixed-size chunks and records how much was read.
 * @param {string} text
 * @param {number} size
 */
function chunkedResponse(text, size) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  const stream = new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(offset, offset + size));
      offset += size;
    },
  });
  return {response: new Response(stream), bytesRead: () => Math.min(offset, bytes.length), total: bytes.length};
}

const stream = chunkedResponse(html, 4096);
const offerings = rowsToOfferings(await parseTeachingResponse(stream.response));
const byCode = (code) => offerings.courses.filter((course) => course.code === code);

test('parses the year and the legend from the page', () => {
  assert.equal(offerings.year, '2026-2027');
  assert.deepEqual(offerings.legend, {
    'cc-yellow-light': 'Required',
    'cc-teal-light': 'Required/Core',
    'cc-green-light': 'Core',
    'cc-purple-light': 'Capstone',
    // This entry comes from a <td> whose </td> is missing in the source.
    'cc-yellow': 'Seminar',
  });
});

test('stops downloading at the first grad course', () => {
  assert.ok(stream.bytesRead() < stream.total * 0.6,
      `read ${stream.bytesRead()} of ${stream.total} bytes`);
  for (const course of offerings.courses) {
    const number = Number(course.code.slice(4, 7));
    assert.ok(number >= 100 && number <= 499, course.code);
  }
  assert.equal(byCode('CSE 501').length, 0);
});

test('parses a required course with two sections per quarter', () => {
  assert.deepEqual(byCode('CSE 311'), [{
    code: 'CSE 311',
    title: 'Foundations I',
    tag: 'required',
    quarters: {
      Autumn: {status: 'offered', instructors: ['Weber'], sections: 2},
      Winter: {status: 'offered', instructors: ['Wilcox'], sections: 2},
      Spring: {status: 'offered', instructors: ['Beame', 'Brunelle'], sections: 2},
    },
  }]);
});

test('handles joint courses, empty quarters, entities and letter suffixes', () => {
  const [arch] = byCode('CSE 469');
  assert.equal(arch.tag, 'core');
  assert.deepEqual(arch.quarters.Autumn, {status: 'joint', department: 'ECE'});
  assert.equal(arch.quarters.Winter.instructors[0], 'Oskin');

  assert.equal(byCode('CSE 462')[0].quarters.Autumn, undefined);
  assert.deepEqual(byCode('CSE 373')[0].quarters.Winter.instructors, ['Champion', 'Wortzman']);
  assert.equal(byCode('CSE 481SYS')[0].tag, 'capstone');
  assert.equal(byCode('CSE 190B')[0].tag, 'seminar');
  assert.ok(byCode('CSE 481').length > 1, 'topic variants share a code and are all kept');
  assert.equal(offerings.courses.some((course) => /EE/.test(course.code)), false);
});

test('parses merged and placeholder cells', () => {
  assert.deepEqual(byCode('CSE 197Z')[0].quarters.Autumn,
      {status: 'merged', mergedWith: 'CSE 197W'});
  assert.deepEqual(byCode('CSE 122')[0].quarters.Spring,
      {status: 'offered', instructors: ['Natsuhara'], sections: 2});
});

test('the real page passes validation', () => {
  assert.deepEqual(validateOfferings(offerings, '2026-2027'), []);
  assert.ok(offerings.courses.length >= 100, `${offerings.courses.length} courses`);
});

test('validation rejects truncated data or the wrong year', () => {
  const truncated = {...offerings, courses: offerings.courses.slice(0, 10)};
  const problems = validateOfferings(truncated, '2026-2027');
  assert.ok(problems.some((p) => p.startsWith('only 10 courses')));
  assert.ok(problems.includes('missing CSE 332'));
  assert.ok(validateOfferings(offerings, '2027-2028')[0].startsWith('page year'));
});

test('rowsToOfferings throws when the table layout is unrecognizable', () => {
  assert.throws(() => rowsToOfferings([[{className: '', colspan: 1, text: 'Hello'}]]),
      /Header row/);
});

test('parseQuarterCell covers each cell kind', () => {
  assert.equal(parseQuarterCell(''), null);
  assert.deepEqual(parseQuarterCell('x'), {status: 'offered', instructors: [], sections: 1});
  assert.deepEqual(parseQuarterCell('x?'), {status: 'maybe'});
  assert.deepEqual(parseQuarterCell('TBD'), {status: 'offered', instructors: [], sections: 1});
  assert.deepEqual(parseQuarterCell('STAT'), {status: 'joint', department: 'STAT'});
  assert.deepEqual(parseQuarterCell('[merged 197W]'), {status: 'merged', mergedWith: 'CSE 197W'});
  assert.deepEqual(parseQuarterCell('Kasikci & St. Wang'),
      {status: 'offered', instructors: ['Kasikci', 'St. Wang'], sections: 2});
  assert.deepEqual(parseQuarterCell('Mankoff (W)'),
      {status: 'offered', instructors: ['Mankoff'], sections: 1, writing: true});
});

test('cleanText decodes entities and collapses whitespace', () => {
  assert.equal(cleanText('  Champion&amp;Wortzman\n  &#39;x&#x27;&nbsp;'), 'Champion&Wortzman \'x\'');
});

test('academic year rolls over in July and maps to the page URL', () => {
  assert.equal(academicYear(new Date('2026-11-24T00:00:00Z')), '2026-2027');
  assert.equal(academicYear(new Date('2027-06-30T00:00:00Z')), '2026-2027');
  assert.equal(academicYear(new Date('2027-07-01T00:00:00Z')), '2027-2028');
  assert.equal(shiftYear('2026-2027', 1), '2027-2028');
  assert.equal(teachingUrl('2026-2027'),
      'https://courses.cs.washington.edu/courses/cse000/time-sched/teaching2026-2027.html');
});

test('output is identical whatever the chunk boundaries (split tags, entities, UTF-8)', async () => {
  const expected = JSON.stringify(offerings);
  for (const size of [1, 7, 333, 1 << 20]) {
    const rows = await parseTeachingResponse(chunkedResponse(html, size).response);
    assert.equal(JSON.stringify(rowsToOfferings(rows)), expected, `chunk size ${size}`);
  }
});

test('scanner ignores lookalike tags and handles uppercase and self-closing tags', async () => {
  const page = '<html><head><title>t</title></head><body><table>' +
      '<TR><TD class="h">2026-2027</TD><td>Autumn</td><td>Winter</td><td>Spring</td>' +
      '<td>Title</td></tr>' +
      '<tr><td>311</td><td>A<br/>B</td><td><tbody></tbody>x?</td><td></td>' +
      '<td>Foo<thead></thead> Bar</td></tr></table></body></html>';
  const result = rowsToOfferings(await parseTeachingResponse(new Response(page)));
  assert.deepEqual(result.courses, [{
    code: 'CSE 311', title: 'Foo Bar', tag: null,
    quarters: {
      Autumn: {status: 'offered', instructors: ['A B'], sections: 1},
      Winter: {status: 'maybe'},
    },
  }]);
});
