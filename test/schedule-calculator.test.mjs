import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { CourseGraph } from '../extension/scripts/course-graph.js';
import { ScheduleCalculator, genEdRequirements, splitGenEdRequirements } from '../extension/scripts/schedule-calculator.js';
import { resolveRequirements } from '../extension/scripts/requirement-resolver.js';

/** Catalog entry in the same shape as uw_cse_courses.json. */
function entry(code, prerequisite_courses = [], credits = 4) {
  return { code, credits_min: credits, credits_max: credits, max_total_credits: null, prerequisite_courses };
}

// CSE 100 -> CSE 200 -> CSE 300 is a chain; the other courses are unrelated.
const catalog = [
  entry('CSE 100'),
  entry('CSE 123'),
  entry('CSE 331'),
  entry('CSE 333'),
  entry('CSE 200', [['CSE 100']]),
  entry('CSE 300', [['CSE 200']]),
];
const goals = { desired: ['CSE 300'], fundamental: new Set(), core: new Set() };

test('ScheduleCalculator: scoreEligible() only scores eligible courses', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const scores = ScheduleCalculator.scoreEligible(graph, new Set(), goals);
  assert.deepStrictEqual([...scores.keys()].sort(), ['CSE 100', 'CSE 123', 'CSE 331', 'CSE 333']);
});

test('ScheduleCalculator: scoreEligible() applies correct scores to different course types', async () => {
  const [fundamentalJson, coreJson] = await Promise.all([
    fs.readFile('./extension/data/uw_cse_fundamental_courses.json', 'utf8'),
    fs.readFile('./extension/data/uw_cse_core_courses.json', 'utf8'),
  ]);
  const fundamentalCourses = new Set(JSON.parse(fundamentalJson).map((course) => course.code));
  const coreCourses = new Set(JSON.parse(coreJson).map((course) => course.code));
  const graph = CourseGraph.fromCatalog(catalog);
 
  // Prereq of desired course adds 10 plus chain length
  const early = ScheduleCalculator.scoreEligible(graph, new Set(), goals);
  assert.equal(early.get('CSE 100'), 13); // 10 + chain of 3 (100 -> 200 -> 300)
  assert.equal(early.get('CSE 123'), 0);
 
  // Desired courses add 100
  const late = ScheduleCalculator.scoreEligible(graph, new Set(['CSE 100', 'CSE 200']), goals);
  assert.equal(late.get('CSE 300'), 100);
 
  // Fundamental courses are weighted more heavily than core courses.
  const fundamental = ScheduleCalculator.scoreEligible(graph, new Set(), {
    desired: ['CSE 300'],
    fundamental: fundamentalCourses,
    core: new Set(),
  });
  const core = ScheduleCalculator.scoreEligible(graph, new Set(), {
    desired: ['CSE 300'],
    fundamental: new Set(),
    core: coreCourses,
  });
  const both = ScheduleCalculator.scoreEligible(graph, new Set(), {
    desired: ['CSE 300'],
    fundamental: fundamentalCourses,
    core: coreCourses,
  });
  assert.equal(fundamental.get('CSE 123'), 2);
  assert.equal(core.get('CSE 333'), 1);
  assert.equal(both.get('CSE 331'), 3);
});

const scores = new Map([
  ['CSE 100', 5],
  ['CSE 150', 3],
  ['CSE 200', 9],
  ['CSE 300', 0],
]);

test('ScheduleCalculator: bestSchedule() picks the highest-scoring courses up to maxCourses', () => {
  const { courses, score } = ScheduleCalculator.bestSchedule(scores, { maxCourses: 2 });
  assert.deepStrictEqual(courses.sort(), ['CSE 100', 'CSE 200']);
  assert.equal(score, 14);
});

test('ScheduleCalculator: bestSchedule() respects the credit cap', () => {
  const credits = () => 4;
  const { courses } = ScheduleCalculator.bestSchedule(scores, { maxCourses: 3, maxCredits: 8, credits });
  assert.equal(courses.length, 2);
});

test('ScheduleCalculator: bestSchedule() skips conflicting courses', () => {
  const conflicts = (a, b) => [a, b].includes('CSE 200') && [a, b].includes('CSE 100');
  const { courses } = ScheduleCalculator.bestSchedule(scores, { maxCourses: 2, conflicts });
  assert.deepStrictEqual(courses.sort(), ['CSE 150', 'CSE 200']); // 200 + 150 beats 100 + 150
});

test('ScheduleCalculator: bestSchedule() pads schedule with zero-score courses when includeZeroScore is set', () => {
  const { courses } = ScheduleCalculator.bestSchedule(scores, { maxCourses: 4, includeZeroScore: true });
  assert.ok(courses.includes('CSE 300'));
});

test('ScheduleCalculator: planQuarters() courses unlock future courses', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const plan = ScheduleCalculator.planQuarters(graph, [], ['Q1', 'Q2', 'Q3'], { ...goals, maxCourses: 1 });
  assert.deepStrictEqual(plan.map((q) => q.courses), [['CSE 100'], ['CSE 200'], ['CSE 300']]);
});

test('ScheduleCalculator: planQuarters() does not repeat courses', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const plan = ScheduleCalculator.planQuarters(graph, ['CSE 100'], ['Q1', 'Q2'], { ...goals, maxCourses: 1 });
  const all = plan.flatMap((q) => q.courses);
  assert.ok(!all.includes('CSE 100'));
  assert.equal(new Set(all).size, all.length);
});

test('ScheduleCalculator: splitGenEdRequirements() does not modify the requirements it is given', () => {
  const requirements = ['CSE 403', { name: 'XXX', courseType: ['A&H', 'SSc'], credits: 10 }];
  const copy = structuredClone(requirements);
  splitGenEdRequirements(requirements);
  assert.deepStrictEqual(requirements, copy);
});

test('ScheduleCalculator: planQuarters() does not use up the remainingGenEds rows, so the same rows can plan again', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const remainingGenEds = [{ courseType: ['W'], credits: 10 }];
  const options = { ...goals, remainingGenEds, maxTotalCourses: 2 };
  const first = ScheduleCalculator.planQuarters(graph, [], ['Q1', 'Q2', 'Q3'], options);
  const second = ScheduleCalculator.planQuarters(graph, [], ['Q1', 'Q2', 'Q3'], options);
  assert.deepStrictEqual(second, first);
  assert.deepStrictEqual(remainingGenEds, [{ courseType: ['W'], credits: 10 }]);
});

test('ScheduleCalculator: planQuarters() adds no placeholders when the CSE courses already fill the credit limit', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const [first] = ScheduleCalculator.planQuarters(graph, [], ['Q1'], {
    ...goals,
    remainingGenEds: [{ courseType: ['W'], credits: 10 }],
    maxTotalCredits: 4, // CSE 100 is 4 credits, so nothing is left
  });
  assert.deepStrictEqual(first.courses, ['CSE 100']);
  assert.deepStrictEqual(first.placeholders, []);
});

test('ScheduleCalculator: rows the splitter keeps still get the resolver\'s own warnings', async () => {
  const realCatalog = JSON.parse(await fs.readFile('./extension/data/uw_cse_courses.json', 'utf8'));
  const graph = CourseGraph.fromCatalog(realCatalog);
  const { resolverRequirements } = splitGenEdRequirements([
    { name: 'XXX', courseType: 'W', credits: 10 }, // handled by placeholders, so no warning
    'ENGL 131', // a specific non-CSE course is not in the planning catalog
  ]);
  const { warnings } = resolveRequirements(resolverRequirements, new Set(), graph, realCatalog, []);
  assert.deepStrictEqual(warnings, ['ENGL 131: this course is not supported by the planning catalog.']);
});

test('ScheduleCalculator: planQuarters() adds placeholders for remainingGenEds', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const [first] = ScheduleCalculator.planQuarters(graph, [], ['Q1'], {
    ...goals,
    remainingGenEds: [{ courseType: ['W'], credits: 10 }],
  });
  assert.deepStrictEqual(first.courses, ['CSE 100']);
  assert.ok(first.placeholders.length > 0);
  assert.deepStrictEqual(first.placeholders[0], { type: 'W', label: 'Writing placeholder', credits: 5 });
  assert.equal(first.totalCourses, first.courses.length + first.placeholders.length);
  assert.equal(first.totalCredits, first.credits + 5 * first.placeholders.length);
});

test('ScheduleCalculator: planQuarters() adds placeholders for takenGenEds using the default requirements', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  // Nothing taken, so every requirement is still needed. CSE 100 (4 cr) leaves room for two 5-credit
  // placeholders under the default 18-credit limit.
  const [first] = ScheduleCalculator.planQuarters(graph, [], ['Q1'], { ...goals, takenGenEds: [] });
  assert.deepStrictEqual(first.placeholders.map((p) => p.type), ['A&H', 'SSc']);
});

test('ScheduleCalculator: LANG places one placeholder per quarter starting after the earned courses', () => {
  const graph = CourseGraph.fromCatalog([]);
  const quarters = ['Q1', 'Q2', 'Q3', 'Q4'];
  const requirements = genEdRequirements({ langCredits: 15 });
  for (let earnedCourses = 0; earnedCourses <= 3; earnedCourses++) {
    const takenGenEds = Array.from({length: earnedCourses}, (_, i) => [`LANG ${101 + i}`, 'LANG', 5]);
    const plan = ScheduleCalculator.planQuarters(graph, [], quarters, {
      desired: [], takenGenEds, requirements, maxTotalCourses: 1,
    });
    assert.deepEqual(
      plan.map(({placeholders}) => placeholders.filter(({type}) => type === 'LANG').map(({credits}) => credits)),
      quarters.map((_, i) => i >= earnedCourses && i < 3 ? [5] : []),
    );
  }
});

test('ScheduleCalculator: LANG leaves the sequence unplaced if a first-quarter start cannot continue', () => {
  const graph = CourseGraph.fromCatalog([
    entry('CSE 100'), entry('CSE 200', [['CSE 100']], 6), entry('CSE 300', [['CSE 200']]),
  ]);
  const plan = ScheduleCalculator.planQuarters(graph, [], ['Q1', 'Q2', 'Q3'], {
    ...goals,
    remainingGenEds: [{ courseType: 'LANG', credits: 15 }],
    maxTotalCredits: 9,
  });
  assert.deepEqual(plan.map(({courses}) => courses), [['CSE 100'], ['CSE 200'], ['CSE 300']]);
  assert.ok(plan.every(({placeholders}) => placeholders.length === 0));
});

test('ScheduleCalculator: planQuarters() adds no placeholders when every requirement is already met', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const takenGenEds = [
    ['ENGL 131', 'ENGL', 5],
    ['MATH 126', 'RSN', 5],
    ['ENGL 281', 'W', 10],
    ['ART 101', 'A&H', 20],
    ['SOC 110', 'SSc', 20],
    ['BIOL 180', 'NSc', 20],
    ['ANY 100', 'AOI', 15],
    ['DIV 100', 'DIV', 5],
  ];
  const plan = ScheduleCalculator.planQuarters(graph, [], ['Q1', 'Q2'], { ...goals, takenGenEds });
  assert.ok(plan.every((q) => q.placeholders.length === 0));
});

test('ScheduleCalculator: planQuarters() adds no placeholders field unless gen eds are given', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const [first] = ScheduleCalculator.planQuarters(graph, [], ['Q1'], goals);
  assert.equal('placeholders' in first, false);
});

test('ScheduleCalculator: planQuarters() keeps adding placeholders in later quarters until the credits are placed', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const plan = ScheduleCalculator.planQuarters(graph, [], ['Q1', 'Q2', 'Q3', 'Q4'], {
    ...goals,
    remainingGenEds: [{ courseType: ['W'], credits: 10 }],
    maxTotalCourses: 2,
  });
  const quartersWithPlaceholders = plan.filter((q) => q.placeholders.length > 0).length;
  const placed = plan.flatMap((q) => q.placeholders).reduce((sum, p) => sum + p.credits, 0);
  assert.equal(quartersWithPlaceholders, 2); // one 5-credit placeholder in each of two quarters
  assert.equal(placed, 10);
});

/** Builds a section using the Winter catalog's meeting format. */
function section(name, sln, type, days, start_time, end_time) {
  return {section: name, sln, type, meetings: [{days, start_time, end_time}]};
}

test('Winter plans expand lecture and quiz meetings into a weekly schedule', () => {
  const lecture = section('A', '10001', 'lecture', ['M', 'W'], '10:00', '10:50');
  const quiz = section('AA', '10002', 'quiz', ['T'], '09:00', '09:50');
  const graph = CourseGraph.fromCatalog([{
    ...entry('CSE 100'), sections: [lecture], quiz_sections: [quiz],
  }]);
  const [winter] = ScheduleCalculator.planQuarters(graph, [], ['Winter 2027'], {desired: ['CSE 100']});

  assert.deepEqual(winter.sections, [{code: 'CSE 100', lecture, quiz}]);
  assert.deepEqual(winter.weeklySchedule, [
    {day: 'M', code: 'CSE 100', section: 'A', type: 'lecture', sln: '10001', start_time: '10:00', end_time: '10:50'},
    {day: 'T', code: 'CSE 100', section: 'AA', type: 'quiz', sln: '10002', start_time: '09:00', end_time: '09:50'},
    {day: 'W', code: 'CSE 100', section: 'A', type: 'lecture', sln: '10001', start_time: '10:00', end_time: '10:50'},
  ]);
});

test('Winter plans choose a matching quiz that fits around other lectures', () => {
  const lecture = section('A', '10001', 'lecture', ['M'], '09:00', '10:00');
  const otherLecture = section('A', '10006', 'lecture', ['Th'], '10:00', '11:00');
  const conflictingQuiz = section('AA', '10002', 'quiz', ['Th'], '10:30', '11:30');
  const matchingQuiz = section('AB', '10003', 'quiz', ['Th'], '11:00', '12:00');
  const graph = CourseGraph.fromCatalog([
    {...entry('CSE 100'), sections: [lecture, section('B', '10004', 'lecture', ['Th'], '10:00', '11:00')],
      quiz_sections: [conflictingQuiz, section('BA', '10005', 'quiz', ['F'], '09:00', '10:00'), matchingQuiz]},
    {...entry('CSE 150'), sections: [otherLecture]},
  ]);
  const [winter] = ScheduleCalculator.planQuarters(graph, [], ['Winter 2027'],
      {desired: ['CSE 100', 'CSE 150']});

  assert.deepEqual(winter.sections, [
    {code: 'CSE 100', lecture, quiz: matchingQuiz},
    {code: 'CSE 150', lecture: otherLecture, quiz: null},
  ]);
  const thursday = winter.weeklySchedule.filter(({day}) => day === 'Th');
  assert.equal(thursday.length, 2);
  assert.equal(thursday[0].end_time, thursday[1].start_time);
});

test('Winter plans defer a course when its required quiz cannot fit', () => {
  const graph = CourseGraph.fromCatalog([
    {...entry('CSE 100'), sections: [section('A', '10001', 'lecture', ['M'], '09:00', '10:00')],
      quiz_sections: [section('AA', '10002', 'quiz', ['T'], '10:00', '11:00')]},
    {...entry('CSE 150'), sections: [section('A', '10003', 'lecture', ['W'], '09:00', '10:00')],
      quiz_sections: [section('AA', '10004', 'quiz', ['T'], '10:30', '11:30')]},
  ]);
  const options = {desired: ['CSE 100', 'CSE 150']};
  const [winter, spring] = ScheduleCalculator.planQuarters(graph, [], ['Winter 2027', 'Spring 2027'], options);
  assert.deepEqual(winter.courses, ['CSE 100']);
  assert.deepEqual(winter.weeklySchedule.map(({sln}) => sln), ['10001', '10002']);
  assert.deepEqual(spring.courses, ['CSE 150']);

  const [untimed] = ScheduleCalculator.planQuarters(graph, [], ['Winter 2027'], {...options, includeTimes: false});
  assert.deepEqual(untimed, {quarter: 'Winter 2027', courses: ['CSE 100', 'CSE 150'], credits: 8});
});

test('ScheduleCalculator: planQuarters() only places courses in quarters they are offered', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const offered = { 'CSE 100': ['Q1'], 'CSE 200': ['Q3'], 'CSE 300': ['Q1', 'Q2', 'Q3'] };
  const asked = [];
  const plan = ScheduleCalculator.planQuarters(graph, new Set(), ['Q1', 'Q2', 'Q3'], {
    desired: ['CSE 300'],
    isOffered: (code, quarter) => {
      asked.push(quarter);
      return offered[code]?.includes(quarter) ?? true;
    },
  });
  // CSE 200 waits for Q3, so CSE 300 can't follow it inside the plan.
  assert.deepStrictEqual(plan.map((q) => q.courses), [['CSE 100'], [], ['CSE 200']]);
  assert.deepStrictEqual([...new Set(asked)], ['Q1', 'Q2', 'Q3']);
});

test('ScheduleCalculator: resolveRequirements() skips placeholder choices that are not offered', () => {
  const graph = CourseGraph.fromCatalog(catalog);
  const offered = (code) => code !== 'CSE 100';
  const { desired, warnings } = resolveRequirements(
    [{ name: 'CSE 1XX' }, { name: 'CSE 300' }], new Set(), graph, catalog, [], { isOffered: offered });
  // CSE 100 is skipped for the 1XX slot, so the next choice (CSE 123) fills it. CSE 300 stays a
  // goal (as an exact course) even though its chain needs CSE 100, so the planner can explain why
  // it isn't scheduled.
  assert.deepStrictEqual(desired, ['CSE 300', 'CSE 123']);
  assert.deepStrictEqual(warnings, []);
});
