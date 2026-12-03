/**
 * Holds all filter functions that the DARS scraper uses to get a more accurate requirement Course list
 */

/**
 * Interface to choose which filter function to use depending on the major
 * @param {string} major_name the major that is chosen to search for courseTypes
 * @param {NodeList} completed the list of classes that the user has completed, returned from getFinishedCourses from ../dars-scraper.js
 * @param {NodeList} required the approximate list of classes, returned from getRequiredCourses from ../dars-scraper.js
 * @returns a new Course list of required courses that removed already completed classes from the required list
 */
export function returnFilter(major_name, completed, required) {
    switch (major_name) {
        case "DS":
            return filterRequirements_TSCI(completed, required);
        case "CE":
            return filterRequirements_CE(completed, required);
        default:
            return filterRequirements_CS(completed, required);
    }
}

/**
 * Compares required courses to completed courses to see if any requirements are alrady fulfilled.
 * Currently checks for: MATH 124-126, MATH 208, CSE 311-312, CSE 331-332, CSE 421, CSE 442, CSE 444, CSE 446
 * 
 * @param {!Array<!Course>} completed a list of completed courses from getFinishedCourses
 * @param {!Array<!Course>} required an list of required courses that was constructed by a requirements organizer
 * @returns a list of filtered required coursese i.e. courses that are actually required
 */
function filterRequirements_TSCI(completed, required) {
    let new_required = [];
    for (let i = 0; i < required.length; i++) {
        let index = -1;
        switch (required[i].name) {
            case "MATH 124":
                index = CourseNameIndexOf(completed, "MATH (124|134)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "MATH 125":
                index = CourseNameIndexOf(completed, "MATH (125|135)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "MATH 126":
                index = CourseNameIndexOf(completed, "MATH (126|136)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "MATH 208":
                index = CourseNameIndexOf(completed, "MATH (208|136)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 311":
                index = CourseNameIndexOf(completed, "CSE 311");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 312":
                index = CourseNameIndexOf(completed, "CSE 312");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 331":
                index = CourseNameIndexOf(completed, "CSE 331");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 332":
                index = CourseNameIndexOf(completed, "CSE 332");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 421":
                index = CourseNameIndexOf(completed, "CSE 421");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 444":
                index = CourseNameIndexOf(completed, "CSE 444");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 446":
                index = CourseNameIndexOf(completed, "CSE 446");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 442":
                index = CourseNameIndexOf(completed, "CSE 442");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            default:
                new_required.push(required[i]);
        }
    }
    return new_required;
}
/**
 * Compares required courses to completed courses to see if any requirements are alrady fulfilled.
 * Currently checks for: MATH 124-126, MATH 208, CSE 311-312, and CSE 331-332
 * 
 * @param {!Array<!Course>} completed a list of completed courses from getFinishedCourses
 * @param {!Array<!Course>} required an list of required courses that was constructed by a requirements organizer
 * @returns a list of filtered required coursese i.e. courses that are actually required
 */
function filterRequirements_CS(completed, required) {
    let new_required = [];
    for (let i = 0; i < required.length; i++) {
        let index = -1;
        switch (required[i].name) {
            case "MATH 124":
                index = CourseNameIndexOf(completed, "MATH (124|134)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "MATH 125":
                index = CourseNameIndexOf(completed, "MATH (125|135)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "MATH 126":
                index = CourseNameIndexOf(completed, "MATH (126|136)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "MATH 208":
                index = CourseNameIndexOf(completed, "MATH (208|136)");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 311":
                index = CourseNameIndexOf(completed, "CSE 311");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 312":
                index = CourseNameIndexOf(completed, "CSE 312");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 331":
                index = CourseNameIndexOf(completed, "CSE 331");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 332":
                index = CourseNameIndexOf(completed, "CSE 332");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            default:
                new_required.push(required[i]);
                break;
        }
    }
    return new_required;
}
/**
 * Compares required courses to completed courses to see if any requirements are alrady fulfilled.
 * Currently checks for: CSE 351, CSE 369, and CSE 371
 * 
 * @param {!Array<!Course>} completed a list of completed courses from getFinishedCourses
 * @param {!Array<!Course>} required an list of required courses that was constructed by a requirements organizer
 * @returns a list of filtered required coursese i.e. courses that are actually required
 */
function filterRequirements_CE(completed, required) {
    let new_required = [];
    for (let i = 0; i < required.length; i++) {
        let index = -1;
        switch (required[i].name) {
            case "CSE 351":
                index = CourseNameIndexOf(completed, "CSE 351");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 369":
                index = CourseNameIndexOf(completed, "CSE 369");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            case "CSE 371":
                index = CourseNameIndexOf(completed, "CSE 371");
                if (index == -1) {
                    new_required.push(required[i]);
                }
                break;
            default:
                new_required.push(required[i]);
                break;
        }
    }
    return new_required;
}

function CourseNameIndexOf(array, target) {
    for (let i = 0; i < array.length; i++) {
        if (array[i].name.match(target) !== null) {
            return i;
        }
    }
    return -1;
}



