import assert from 'node:assert/strict';
import test from 'node:test';
import {retrieveFinishedClasses} from '../extension/scripts/dars-scraper.js'
import {retrieveRequiredClasses} from '../extension/scripts/dars-scraper.js'
import {returnFilter} from '../extension/scripts/scraper-scripts/degree-filters.js'
import {Course} from '../extension/scripts/classes.js'

// Finished courses

const class1 = new Course("HSTAA 231", ["W"], 5, "Finished course");
const class2 = new Course("CSE 391", ["CSE"], 1, "Finished course");
const class3 = new Course("HSTAA 231", ["DIV"], 5, "Finished course");
test('Empty List of Finished Classes: 0 iterations', () => {
    let empty_list = [];
    let empty_input = [];
    assert.deepStrictEqual(retrieveFinishedClasses(empty_input), empty_list);
  });

test('One Finished Class: 1 iteration', () => {
  let input = [["CSE 391", "CSE", 1]];
  assert.deepStrictEqual(retrieveFinishedClasses(input), [class2]);
});

test('Two Finished Classes: 2+ iteration', () => {
  let input = [["CSE 391", "CSE", 1], ["HSTAA 231", "DIV", 5]];
  assert.deepStrictEqual(retrieveFinishedClasses(input), [class2, class3]);
});

test('Two Finished Classes with one duplicate name (DIV and W): 2+ iterations', () => {
  let input = [["CSE 391", "CSE", 1], ["HSTAA 231", "DIV", 5], ["HSTAA 231", "W", 5]];
  const expected_merge = new Course("HSTAA 231", ["DIV", "W"], 5, "Finished course");
  assert.deepStrictEqual(retrieveFinishedClasses(input), [class2, expected_merge]);
});

// Required courses

const class4 = new Course("XXX", ["W"], 5, "required");
const class5 = new Course("CSE 3XX/4XX", ["CSE, A&H"], 4, "alternative: XXX");
test('Empty List of Required Classes: 0 iterations', () => {
    let empty_list = [];
    let empty_input = [];
    assert.deepStrictEqual(retrieveRequiredClasses(empty_input), empty_list);
  });

test('One Required Class: 1 iteration', () => {
  let input = [["XXX", "W", 5, "required"]];
  assert.deepStrictEqual(retrieveRequiredClasses(input), [class4]);
});

test('Two Required Classes: 2+ iteration', () => {
  let input = [["XXX", "W", 5, "required"], ["CSE 3XX/4XX", "CSE, A&H", 4, "alternative: XXX"]];
  assert.deepStrictEqual(retrieveRequiredClasses(input), [class4, class5]);
});

// Filters
const finished1 = [new Course("CSE 331", ["CSE"], 4, "finished")];
const finished2 = [new Course("CSE 444", ["CSE"], 4, "finished"), new Course("CSE 446", ["CSE"], 4, "finished")];
const required1 = [new Course("CSE 331", ["CSE"], 4, "required"),new Course("CSE 332", ["CSE"], 4, "required"), new Course("SOC 225", ["TSCI-SOC"], 5, "required")]
const required2 = [new Course("CSE 444", ["CSE"], 4, "required"), new Course("CSE 442", ["CSE"], 4, "required"), new Course("CSE 484", ["CSE"], 4, "required"), new Course("CSE 446", ["CSE"], 4, "required")];
const filtered_list1 = [new Course("CSE 332", ["CSE"], 4, "required"), new Course("SOC 225", ["TSCI-SOC"], 5, "required")]
const filtered_list2 = [new Course("CSE 442", ["CSE"], 4, "required"), new Course("CSE 484", ["CSE"], 4, "required")]

test('Filter: Empty List of Finished Classes: 0 iterations', () => {
  let empty_input = [];
  assert.deepStrictEqual(returnFilter("DS", empty_input, required1), required1);
});

test('Filter: Empty List of Required Classes: 0 iterations', () => {
  let empty_list = [];
  assert.deepStrictEqual(returnFilter("DS", finished1, empty_list), empty_list);
});

test('Filter: One Required Class To Remove and Different Major: 1 iteration', () => {
  assert.deepStrictEqual(returnFilter("CS", finished1, required1), filtered_list1);
});

test('Filter: One Required Class To Remove: 1 iteration', () => {
  assert.deepStrictEqual(returnFilter("DS", finished1, required1), filtered_list1);
});

test('Filter: Two Required Classes To Remove: 2+ iteration', () => {
  assert.deepStrictEqual(returnFilter("DS", finished2, required2), filtered_list2);
});