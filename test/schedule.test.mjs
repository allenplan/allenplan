import assert from 'node:assert/strict';
import test from 'node:test';
import {groupSchedule, isImportedDars, scheduleFromDars, planDarsSchedule, parseDesiredCourses, scheduleQuarters} from '../extension/scripts/schedule.mjs';

test('start quarter controls ordering, year rollover, and empty quarter labels', () => {
  const options = {startQuarter: 'Autumn', startYear: 2032};
  assert.deepEqual(scheduleQuarters(options), ['Autumn 2032', 'Winter 2033', 'Spring 2033']);
  assert.deepEqual(scheduleQuarters({startQuarter: 'Spring', startYear: 2026}),
      ['Spring 2026', 'Autumn 2026', 'Winter 2027']);
  const courses = scheduleFromDars([[], ['CSE 300']], catalog, [], options);
  assert.deepEqual(courses.map((course) => course.quarter), scheduleQuarters(options));
  assert.deepEqual(groupSchedule([], undefined, scheduleQuarters(options)).map((group) => group.quarter),
      scheduleQuarters(options));
  assert.throws(() => scheduleQuarters({startQuarter: 'Summer', startYear: 2026}), /Choose/);
});

test('always includes the three quarters in academic order', () => {
  assert.deepEqual(groupSchedule([]), [
    {quarter: 'Autumn', courses: []},
    {quarter: 'Winter', courses: []},
    {quarter: 'Spring', courses: []},
  ]);
});

test('groups courses and retains courses with unspecified quarters', () => {
  const courses = [
    Object.freeze({quarter: ' winter ', code: 'CSE 332', credits: 0}),
    {quarter: 'Autumn', name: 'Algorithms'},
    {quarter: 'Summer', title: 'Independent study'},
    {},
  ];
  const groups = groupSchedule(courses);
  assert.equal(groups[0].courses[0].title, 'Algorithms');
  assert.equal(groups[1].courses[0].code, 'CSE 332');
  assert.equal(groups[1].courses[0].credits, '0');
  assert.equal(groups[3].courses.length, 2);
  assert.equal(courses[0].quarter, ' winter ');
});

test('accepts future class instances through a custom adapter', () => {
  class Course {
    /** @return {string} The course label. */
    getLabel() {
      return 'CSE 351';
    }
  }
  const groups = groupSchedule([new Course()], (course) => ({
    quarter: 'Spring', code: course.getLabel(), credits: 4,
  }));
  assert.deepEqual(groups[2].courses, [
    {code: 'CSE 351', title: '', credits: '4'},
  ]);
});

const catalog = [100, 200, 300].map((number, index) => ({
  code: `CSE ${number}`,
  title: `Course ${number}`,
  credits_min: 4,
  credits_max: 4,
  max_total_credits: null,
  prerequisite_courses: index ? [[`CSE ${number - 100}`]] : [],
}));

test('plans from serialized DARS courses, excluding completed prerequisites', () => {
  const audit = [[{name: ' cse   100 '}], [{name: 'CSE 300'}]];
  const before = structuredClone(audit);
  const courses = scheduleFromDars(audit, catalog);
  assert.deepEqual(courses, [
    {quarter: 'Autumn', code: 'CSE 200', title: 'Course 200', credits: 4},
    {quarter: 'Winter', code: 'CSE 300', title: 'Course 300', credits: 4},
  ]);
  assert.deepEqual(audit, before);
  assert.equal(groupSchedule(courses)[2].courses.length, 0);
});

test('rejects missing or malformed audits but accepts empty course lists', () => {
  for (const audit of [null, undefined, [], {}, [[], null], [[{}], []]]) {
    assert.equal(isImportedDars(audit), false);
    assert.throws(() => scheduleFromDars(audit, catalog), /valid degree audit/);
  }
  assert.equal(isImportedDars([[], []]), true);
  assert.deepEqual(scheduleFromDars([[], []], catalog), []);
});

test('does not recommend completed goals or unrelated courses', () => {
  assert.deepEqual(scheduleFromDars([['CSE 300'], ['CSE 300']], catalog), []);
  assert.deepEqual(scheduleFromDars([[], ['MATH 999']], catalog), []);
});

/** Creates a catalog course with optional prerequisites and credits. */
function entry(code, prereqs = [], credits = 4) {
  return {code, title: code, credits_min: credits, credits_max: credits,
    prerequisite_courses: prereqs};
}

const choices = [
  entry('CSE 301'), entry('CSE 302'), entry('CSE 401'), entry('CSE 402'),
  entry('CSE 403', [['CSE 301']]),
];

test('a 4XX slot selects one uncompleted 400-level course', () => {
  const audit = [['CSE 401'], [{name: 'CSE 4XX', credits: 4}]];
  const before = structuredClone(audit);
  const {courses, warnings} = planDarsSchedule(audit, choices);
  assert.deepEqual(courses.map((c) => c.code), ['CSE 402']);
  assert.deepEqual(warnings, []);
  assert.deepEqual(audit, before);
});

test('repeated and overlapping placeholders reserve different courses', () => {
  const {courses, warnings} = planDarsSchedule([[], [
    {name: 'CSE 3XX/4XX'}, {name: 'CSE 4XX'}, {name: 'CSE 4XX'},
  ]], choices);
  assert.equal(courses.length, 3);
  assert.equal(new Set(courses.map((c) => c.code)).size, 3);
  assert.equal(courses.filter((c) => /^CSE 4/.test(c.code)).length, 2);
  assert.deepEqual(warnings, []);
});

test('core slots use the core list and count courses rather than nominal credits', () => {
  const catalog = [entry('CSE 401'), entry('CSE 421', [], 3)];
  const {courses, warnings} = planDarsSchedule([[], [{
    name: 'CSE 4XX', credits: 4, notes: 'https://example.com/#core',
  }]], catalog, [{code: 'CSE 421'}]);
  assert.deepEqual(courses.map((c) => c.code), ['CSE 421']);
  assert.deepEqual(warnings, []);
});

test('CSE category credit totals pool repeated rows without reusing courses', () => {
  const {courses, warnings} = planDarsSchedule([[], [
    {name: 'XXX', courseType: ['CSE'], credits: 1},
    {name: 'XXX', courseType: ['CSE'], credits: 5},
  ]], choices);
  assert.equal(courses.length, 2);
  assert.equal(courses.reduce((sum, c) => sum + c.credits, 0), 8);
  assert.deepEqual(warnings, []);
});

test('exact goals do not also fill additional placeholder slots', () => {
  const {courses} = planDarsSchedule([[], ['CSE 401', 'CSE 4XX']], choices);
  assert.deepEqual(courses.map((c) => c.code), ['CSE 401', 'CSE 402']);
});

test('placeholder goals schedule prerequisite chains in earlier quarters', () => {
  const {courses, warnings} = planDarsSchedule([[], ['CSE 4XX']], [
    entry('CSE 301'), entry('CSE 401', [['CSE 301']]),
  ]);
  assert.deepEqual(courses.map(({code, quarter}) => [code, quarter]), [
    ['CSE 301', 'Autumn'], ['CSE 401', 'Winter'],
  ]);
  assert.deepEqual(warnings, []);
});

test('rejects blocked choices, schedules gen-ed templates, and reports exhausted slots', () => {
  const {courses, warnings} = planDarsSchedule([[], [
    'CSE 4XX', 'CSE 4XX', {name: 'XXX', courseType: ['A&H'], credits: 5},
  ]], [entry('CSE 401', [['MATH 999']]), entry('CSE 402')]);
  assert.deepEqual(courses.filter((c) => !c.isPlaceholder).map((c) => c.code), ['CSE 402']);
  assert.equal(courses.find((c) => c.isPlaceholder).title, 'Arts & Humanities placeholder');
  assert.equal(warnings.length, 1);
  assert.ok(warnings.some((warning) => warning.includes('remaining course slot')));
});

test('quarter course and credit limits still apply and deferred goals are reported', () => {
  const catalog = Array.from({length: 8}, (_, i) => entry(`CSE ${400 + i}`, [], 7));
  const {courses, warnings} = planDarsSchedule([[], Array(8).fill('CSE 4XX')], catalog);
  assert.equal(courses.length, 6);
  for (const quarter of ['Autumn', 'Winter', 'Spring']) {
    assert.equal(courses.filter((c) => c.quarter === quarter).length, 2);
  }
  assert.equal(warnings.length, 2);
});

test('desired course input normalizes, deduplicates and rejects incomplete codes', () => {
  assert.deepEqual(parseDesiredCourses(' cse421, CSE 421;\ncse 451\nE E 469'),
      ['CSE 421', 'CSE 451', 'E E 469']);
  assert.deepEqual(parseDesiredCourses(''), []);
  assert.throws(() => parseDesiredCourses('CSE 4XX'), /Invalid course/);
});

test('all dropdown limits, including zero and four, cap each quarter', () => {
  const catalog = Array.from({length: 12}, (_, i) => entry(`CSE ${400 + i}`));
  const required = catalog.map((course) => course.code);
  for (let maxCourses = 0; maxCourses <= 4; maxCourses++) {
    const {courses} = planDarsSchedule([[], required], catalog, [], {maxCourses});
    for (const quarter of ['Autumn', 'Winter', 'Spring']) {
      assert.equal(courses.filter((course) => course.quarter === quarter).length, maxCourses);
    }
  }
});

test('user desired courses supplement audit goals while retaining prerequisites', () => {
  const {courses, warnings} = planDarsSchedule([[], ['CSE 401']], [
    entry('CSE 301'), entry('CSE 401'), entry('CSE 402', [['CSE 301']]),
  ], [], {maxCourses: 1, desired: ['CSE 402']});
  assert.equal(courses.length, 3);
  const codes = courses.map((course) => course.code);
  assert.ok(codes.includes('CSE 401'));
  assert.ok(codes.indexOf('CSE 301') < codes.indexOf('CSE 402'));
  assert.deepEqual(warnings, []);
});

test('gen-ed-only plans retain template labels, types and partial credits through serialization', () => {
  const audit = [[{name: 'ENGL 111', courseType: ['W'], credits: 5}], [
    {name: 'XXX', courseType: ['W'], credits: 7},
    {name: 'XXX', courseType: ['A&H', 'SSc'], credits: 2},
  ]];
  const before = structuredClone(audit);
  const {courses, warnings} = planDarsSchedule(audit, [], [], {maxCourses: 0});
  assert.equal(courses.reduce((sum, course) => sum + course.credits, 0), 9);
  assert.ok(courses.every((course) => course.isPlaceholder));
  assert.ok(courses.some((course) => course.credits === 2));
  const groups = JSON.parse(JSON.stringify(groupSchedule(courses)));
  assert.ok(groups[0].courses.some((course) => course.type === 'A&H/SSC'));
  assert.ok(groups[0].courses.some((course) => course.title === 'Writing placeholder'));
  assert.deepEqual(warnings, []);
  assert.deepEqual(audit, before);
});

test('language placeholders account for completed courses in imported DARS audits', () => {
  const options = {maxCourses: 0, startQuarter: 'Winter', startYear: 2027};
  const quarters = scheduleQuarters(options);
  for (let earnedCourses = 0; earnedCourses <= 3; earnedCourses++) {
    const finished = Array.from({length: earnedCourses}, (_, i) => ({
      name: `SPAN ${101 + i}`, courseType: ['A&H', 'FORLANG'], credits: 5,
    }));
    const required = [{name: 'XXX', courseType: ['FORLANG'], credits: 15}];
    const {courses, warnings} = planDarsSchedule([finished, required], [], [], options);
    assert.deepEqual(courses.map(({type, quarter, credits}) => [type, quarter, credits]),
        quarters.slice(earnedCourses).map((quarter) => ['LANG', quarter, 5]));
    assert.deepEqual(warnings, []);
  }
});

test('remaining LANG credits can indicate progress when the audit has no typed course history', () => {
  const required = [{name: 'XXX', courseType: ['LANG'], credits: 5}];
  const {courses, warnings} = planDarsSchedule([[], required], []);
  assert.deepEqual(courses.map(({type, quarter, credits}) => [type, quarter, credits]), [['LANG', 'Spring', 5]]);
  assert.deepEqual(warnings, []);
});

test('gen-ed credits beyond the planning horizon remain visible as warnings', () => {
  const {courses, warnings} = planDarsSchedule([[], [
    {name: 'XXX', courseType: ['W'], credits: 100},
  ]], [], [], {maxCourses: 0});
  assert.equal(courses.reduce((sum, course) => sum + course.credits, 0), 45);
  assert.ok(warnings.some((warning) => warning.includes('55 gen-ed credits')));
});

test('Computer Engineering mode schedules E E courses, prioritizes CE fundamentals, and suppresses equivalents', () => {
  const ceCatalog = [
    entry('E E 205'),
    entry('E E 215'),
    entry('CSE 369'),
    entry('CSE 371', [['E E 205', 'E E 215'], ['E E 271', 'CSE 369']], 5),
    entry('CSE 401'),
  ];
  const {courses, warnings} = planDarsSchedule(
      [['E E 215'], ['E E 205', 'CSE 369', 'CSE 371', {name: 'CSE 4XX', notes: '#core'}]],
      ceCatalog,
      [{code: 'CSE 401'}],
      {
        major: 'Computer Engineering',
        fundamentalCatalog: [{code: 'E E 205'}, {code: 'CSE 369'}, {code: 'CSE 371'}],
        maxCourses: 1,
      },
  );
  assert.deepEqual(warnings, []);
  // E E 205 is satisfied by E E 215; CSE 369 (fundamental) unlocks CSE 371 (fundamental) ahead of CSE 401 (core).
  assert.deepEqual(courses.map((course) => course.code), ['CSE 369', 'CSE 371', 'CSE 401']);
});

/** Offerings data in the Worker's format for the given code -> quarter entries. */
function offerings(courses, year = '2026-2027') {
  return {
    schemaVersion: 1, year, sourceUrl: 'x', sourceLastModified: null,
    courses: Object.entries(courses).map(([code, quarters]) => ({code, title: code, tag: null, quarters})),
  };
}
const by = (...instructors) => ({status: 'offered', instructors, sections: instructors.length || 1});
const autumn2026 = {startQuarter: 'Autumn', startYear: 2026};

test('offerings move courses to the quarters they are taught and add instructors', () => {
  const {courses, warnings} = planDarsSchedule([[], ['CSE 300']], catalog, [], {
    ...autumn2026,
    offerings: offerings({
      'CSE 100': {Autumn: by('Ada')},
      'CSE 200': {Spring: by('Grace', 'Linus')},
      'CSE 300': {Autumn: by('Alan')},
    }),
  });
  assert.deepEqual(courses, [
    {quarter: 'Autumn 2026', code: 'CSE 100', title: 'Course 100', credits: 4,
      offering: {status: 'offered', instructors: ['Ada']}},
    {quarter: 'Spring 2027', code: 'CSE 200', title: 'Course 200', credits: 4,
      offering: {status: 'offered', instructors: ['Grace', 'Linus']}},
  ]);
  assert.deepEqual(warnings,
      ['CSE 300: could not fit this goal into the three-quarter plan with its prerequisites.']);
});

test('a goal that is not offered during the plan gets a specific warning', () => {
  const {courses, warnings} = planDarsSchedule([[], ['CSE 401']], choices, [], {
    ...autumn2026, offerings: offerings({'CSE 301': {Autumn: by('Ada')}}),
  });
  assert.deepEqual(courses, []);
  assert.deepEqual(warnings, ['CSE 401: not offered in Autumn 2026, Winter 2027 or Spring 2027 ' +
      'according to the 2026-2027 CSE teaching schedule.']);
});

test('placeholder slots choose courses that are offered during the plan', () => {
  // Alphabetically CSE 401 would be chosen first, but only CSE 402 is offered.
  const {courses, warnings} = planDarsSchedule([[], [{name: 'CSE 4XX'}]], choices, [], {
    ...autumn2026, offerings: offerings({'CSE 402': {Winter: {status: 'joint', department: 'ECE'}}}),
  });
  assert.deepEqual(courses, [{quarter: 'Winter 2027', code: 'CSE 402', title: 'CSE 402', credits: 4,
    offering: {status: 'joint', department: 'ECE'}}]);
  assert.deepEqual(warnings, []);
});

test('quarters past the published schedule are not restricted, with a warning', () => {
  const {courses, warnings} = planDarsSchedule([[], ['CSE 401']], choices, [], {
    startQuarter: 'Spring', startYear: 2027, offerings: offerings({'CSE 301': {Autumn: by('Ada')}}),
  });
  assert.deepEqual(courses, [{quarter: 'Autumn 2027', code: 'CSE 401', title: 'CSE 401', credits: 4}]);
  assert.deepEqual(warnings, ['Autumn 2027, Winter 2028: the 2027-2028 CSE teaching schedule ' +
      'isn\'t published yet, so these quarters weren\'t checked for course availability.']);
});

test('invalid offerings data leaves the plan unrestricted', () => {
  const plain = planDarsSchedule([[], ['CSE 300']], catalog, [], autumn2026);
  for (const bad of [null, [], {schemaVersion: 1, year: '2026-2027', courses: []}]) {
    assert.deepEqual(planDarsSchedule([[], ['CSE 300']], catalog, [], {...autumn2026, offerings: bad}),
        plain);
  }
});

test('groupSchedule keeps only displayable offering fields', () => {
  const [group] = groupSchedule([
    {quarter: 'Autumn', code: 'CSE 1', offering: {status: 'offered', instructors: [' Ada ', 7, ''],
      sections: 2, extra: 'x'}},
    {quarter: 'Autumn', code: 'CSE 2', offering: {status: 'joint', department: 'ECE', extra: 1}},
    {quarter: 'Autumn', code: 'CSE 3', offering: {status: 'maybe'}},
    {quarter: 'Autumn', code: 'CSE 4', offering: {status: 'merged', mergedWith: 'CSE 1'}},
    {quarter: 'Autumn', code: 'CSE 5', offering: 'nonsense'},
  ]);
  assert.deepEqual(group.courses.map((course) => course.offering), [
    {status: 'offered', instructors: ['Ada']},
    {status: 'joint', department: 'ECE'},
    {status: 'maybe'},
    undefined,
    undefined,
  ]);
});

test('real Winter 2027 sections count as offered, and other departments are not restricted', () => {
  // The teaching schedule lists neither course, but CSE 401 has real Winter 2027 sections
  // (as CSE 472 does in the bundled data) and E E 205 isn't a CSE course.
  const lecture = {section: 'A', type: 'lecture', sln: '10001',
    meetings: [{days: ['M', 'W'], start_time: '10:30', end_time: '11:20'}]};
  const timed = [{...entry('CSE 401'), sections: [lecture], quiz_sections: []}, entry('E E 205')];
  const {courses, warnings} = planDarsSchedule([[], ['CSE 401', 'E E 205']], timed, [], {
    startQuarter: 'Winter', startYear: 2027, offerings: offerings({'CSE 301': {Winter: by('Ada')}}),
  });
  assert.deepEqual(courses.map(({quarter, code}) => `${quarter} ${code}`),
      ['Winter 2027 CSE 401', 'Winter 2027 E E 205']);
  assert.equal(courses[0].sections[0].sln, '10001');
  assert.equal(courses[0].offering, undefined, 'no teaching-schedule entry to show');
  // The plan runs into Autumn 2027, which is past the published 2026-27 schedule.
  assert.deepEqual(warnings.filter((warning) => !warning.startsWith('Autumn 2027:')), []);
});
