/**
* Holds the set of functions that returns a course type (e.g CSE, A&H, WRITING, etc) as string for the given div
* Every major may need one of these depending on the implementation of the corresponding organizer and how they insert required courses
* Different majors can re-use searchers if the added code/amount of new course types may not require a whole new function.
*/


/**
 * Interface to choose which courseType function to use depending on the major
 * @param {string} major_name the major that is chosen to search for courseTypes
 * @param {NodeList} course_div the list of classes that the div contains
 * @returns 
 */
export function returnCourseType(major_name, course_div) {
    switch (major_name) {
        case "DS":
            return searchCourseType_CS(course_div);
        case "CE":
            return searchCourseType_CE(course_div);
        default:
            return searchCourseType_CS(course_div);
    }
}

/**
 * Given a class list, returns what type of course the div contains.
 * Currently supports:
 * CSE, DS, CS-MATH, CS-NSc, A&H, SSc, NSc, C, FORLANG, RSN, WRITING, DIV
 * 
 * @param {NodeList} course_div the list of classes that the div contains
 * @returns A string that represents what class
 */
function searchCourseType_CS(course_div) {
    if (course_div.contains("CSCICORE") || course_div.contains("CSCIELEC") || course_div.contains("CSCI-ELEC")) {
        return "CSE";
    } else if (course_div.contains("TSCI-SOC") || course_div.contains("TSCI-DATA")) {
        return "DS";
    } else if (course_div.contains("CS-MATH")) {
        return "CS-MATH";
    } else if (course_div.contains("CSCI-NS")) {
        return "CS-NSc";
    } else if (course_div.contains("A&SA&HY")) {
        return "A&H";
    } else if (course_div.contains("A&SSSCY")) {
        return "SSc";
    } else if (course_div.contains("A&SNSCY")) {
        return "NSc";
    } else if (course_div.contains("ENGLCOMP")) {
        return "C";
    } else if (course_div.contains("FORLANG")) {
        return "FORLANG";
    } else if (course_div.contains("RSN")) {
        return "RSN";
    } else if (course_div.contains("WRITING")) {
        return "WRITING";
    } else if (course_div.contains("DIVERSITY")) {
        return "DIV";
    } else {
        return "courseTypeNotFound";
    }
}
/**
 * Given a class list, returns what type of course the div contains
 * Currently supports:
 * CSE, DS, CE-MATH, CE-NSc, A&H, SSc, A&H/SSc, C, FORLANG, RSN, WRITING, DIV
 * 
 * @param {NodeList} course_div the list of classes that the div contains
 * @returns A string that represents what class
 */
function searchCourseType_CE(course_div) {
    if (course_div.contains("CE-CORE") || course_div.contains("TCE-EL") || course_div.contains("TCECOECR")) {
        return "CSE";
    } else if (course_div.contains("CE-MAT124")) {
        return "CE-MATH";
    } else if (course_div.contains("CE-SCI-R") || course_div.contains("CE-SCI-EL")) {
        return "CE-NSc";
    } else if (course_div.contains("ENGR-A&H")) {
        return "A&H";
    } else if (course_div.contains("ENGR-SSC")) {
        return "SSc";
    } else if (course_div.contains("ENGRAOI10")) {
        return "A&H/SSc";
    } else if (course_div.contains("ENGLCOMP")) {
        return "C";
    } else if (course_div.contains("FORLANG")) {
        return "FORLANG";
    } else if (course_div.contains("RSN")) {
        return "RSN";
    } else if (course_div.contains("CE-WRITE")) {
        return "WRITING";
    } else if (course_div.contains("DIVERSITY")) {
        return "DIV";
    } else {
        return "courseTypeNotFound";
    }
}



