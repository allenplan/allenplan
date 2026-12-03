import { Course } from './classes.js'
import { returnCourseType } from './scraper-scripts/degree-course-type.js';
import { returnFilter } from './scraper-scripts/degree-filters.js';
import { returnRequiredOrganizer } from './scraper-scripts/degree-organizers.js';

// CONSTANTS

const courseNameIndex = 1;
const courseTypeIndex = 2;
const courseCreditIndex = 3;
const courseCCodeIndex = 5;

// DEFENSIVE BOOLEANS

const checkWebsite = true;

/**
 * Parses the user's DARs audit degree and returns a list of completed or in-progress courses
 * Encapsulates these classes in a Course class that has defines its name, courseType, credits, and notes about
 * the class.
 * @returns A list of Course classes that the user has completed or currently have taken
 */
function getFinishedCourses(major_name) {
    const dom_list = parseFinishedCourses(major_name);
    const course_list = retrieveFinishedClasses(dom_list);
    return course_list;
}
/**
 * Parses the user's DARs audit degree and returns a list of requirements that the user needs to complete for the intended degree.
 * Encapsulates these classes in a Course class and may define the name as placeholders that the user can willingly choose (read Course class)
 * Is coupled along with getFinishedCourses to fix limitations from general parsing HTML.
 * @requires getFinishedCourses to give an accurate listing of finished courses with their name and courseType.
 * @returns A list of Course classes that the user has completed or currently have taken
 */
function getRequiredCourses(major_name, finished_courses) {
    const dom_list = parseDARSDocumentRequirements();
    console.log(dom_list);
    const requirement_list = returnRequiredOrganizer(major_name, dom_list); //CERequirementsOrganizer(dom_list);
    console.log(requirement_list);
    const required_course_list = retrieveRequiredClasses(requirement_list);
    console.log(finished_courses);
    console.log(required_course_list);
    const new_requirements = returnFilter(major_name, finished_courses, required_course_list);
    // filterRequirements_CE(finished_courses, required_course_list);
    console.log(new_requirements);
    return new_requirements;
}
/**
 * Parses the student's DARS audit degree page to collect what classes they have completed or are in progress.
 * 
 * Uses the provided Course class as a template to fill out its name, 
 * the course description, and its credits.
 * 
 * @param list the list for the text from the DARS audit degree page, must be formatted like [name, courseType, credits]
 * @returns Course[] an array of courses that the student has finished or is in progress of taking, empty if an error occurs
 * 
 */
export function retrieveFinishedClasses(list) {
    let return_list = [];
    for (let i = 0; i < list.length; i++) {
        //console.log(list[i][courseNameIndex - 1],list[i][courseTypeIndex - 1],list[i][courseCreditIndex - 1]);
        let duplicate = false;
        if (list[i].length !== 3) {
            throw new Error("Invalid size of array for finished course." +
                            "Size was: " + list[i].length + "for index " + i);
        }
        let finished_course;
        // check if duplicate course was found (splitting credits)
        return_list.forEach((course) => {
            if (course.name == list[i][courseNameIndex - 1]) {
                course.courseType.push(list[i][courseTypeIndex - 1]);
                duplicate = true;
            }
        });
        if (!duplicate) {
            try {
                finished_course = new Course(list[i][courseNameIndex - 1],
                                                [list[i][courseTypeIndex - 1]],
                                                list[i][courseCreditIndex - 1],
                                                "Finished course");
            } catch (error) {
                console.log(error);
                return [];
            }
            return_list.push(finished_course);
        }
    }
    return return_list;
}

/**
 * Encapsulates requirements into Course class.
 * 
 * @param {*} list a 2-d list of strings and an array that hold the fields to the Course class
 * @requires list has the strings ordered as [name, [courseType], index, notes] in the inner array
 * @returns list of Course classes that indicate what type of courses the user should be taking
 */
export function retrieveRequiredClasses(list) {
    let return_list = [];
    for (let i = 0; i < list.length; i++) {
        //console.log(list[i][courseNameIndex - 1],list[i][courseTypeIndex - 1], list[i][courseCreditIndex - 1],list[i][3]);
        if (list[i].length !== 4) {
            throw new Error("Invalid size of array for finished course." +
                            "Size was: " + list[i].length + " for index " + i);
        }
        let finished_course;
        try {
            finished_course = new Course(list[i][courseNameIndex - 1],
                                         [list[i][courseTypeIndex - 1]],
                                         list[i][courseCreditIndex - 1],
                                         list[i][3]);
        } catch (error) {
            console.log(error);
            return [];
        }
        return_list.push(finished_course);
    }
    return return_list;
}

/**
 * Reads the document DOM of the DARS audit degree for all the classes that the user has finished and
 * encapsulates in a course Class
 * @requires document.URL === "https://myplan.uw.edu/audit/#/degree"
 * @returns A list of Courses that the user has finished or are in progress of finishing.
 * @throws Error When the website is not the UW degree audit page
 */
function parseFinishedCourses(major_name) {
    if (checkWebsite) {
        if (!document.URL.includes("https://myplan.uw.edu/audit/")) {
            throw new Error("Wrong website. Navigate to https://myplan.uw.edu/audit/#/degree : " + document.URL);
        }
        if (!document.getElementsByClassName("page-heading")[0].innerText.includes("DARS")) {
            throw new Error("Wrong website. Navigate to https://myplan.uw.edu/audit/#/degree : " + document.URL);
        }
    }
    const tables = document.querySelectorAll("tr[class]");
    let finished_courses = [];
    for (let index = 0; index < tables.length; index++) {
        let course_properties = tables[index].children
        const requirement_div_class_list = tables[index].offsetParent.offsetParent.offsetParent.classList;
        const courseType = returnCourseType(major_name, requirement_div_class_list);
        if (courseType === -1) {
            throw new Error("courseType was not found for the class list: " + requirement_div.classList);
        }
        switch (course_properties[courseCCodeIndex].innerText) {
            case ">D": // dropped courses
                continue;
            case ">S": // full course used elsewhere
                continue;
            default:
        }
        let new_course_array = [course_properties[courseNameIndex].innerText,
                                courseType,
                                course_properties[courseCreditIndex].innerText];
        finished_courses.push(new_course_array);
    }
    return finished_courses;
}

/**
 * Reads the document DOM of the DARS audit degree for all the degree sections that the user has not finished and
 * encapsulates in a course Class
 * 
 * Currently is specialized for CSE, CS Data Science, and CE major types. 
 * Needs to be refactored for each indvidual major to include their own edge cases.
 * 
 * @requires document.URL === "https://myplan.uw.edu/audit/#/degree"
 * @returns A list of divs that the user has finished or are in progress of finishing.
 * @throws When the website is not the UW degree audit page
 */
function parseDARSDocumentRequirements() {
    if (checkWebsite) {
        if (!document.URL.includes("https://myplan.uw.edu/audit/")) {
            throw new Error("Wrong website. Navigate to https://myplan.uw.edu/audit/#/degree : " + document.URL);
        }
        if (!document.getElementsByClassName("page-heading")[0].innerText.includes("DARS")) {
            throw new Error("Wrong website. Navigate to https://myplan.uw.edu/audit/#/degree : " + document.URL);
        }
    }
    let results = document.querySelectorAll("div.audit-subrequirement");
    let requirements = [];
    for (let i = 0; i < results.length; i++) {
        const status_div_classes = results[i].children[0].classList;
        if (results[i].offsetParent.classList.contains("Status_NO") && !status_div_classes.contains("Status_OK") && !status_div_classes.contains("Status_IP")) {
            requirements.push(results[i]);
        }
    }
    // temporary fix for CSCI-NSC, refactor to fix this for CSE
    let temp = document.querySelector("div.CSCI-NS");
    if (temp !== null) {
        const status_div_classes = temp.children[0].classList;
        if (temp.classList.contains("Status_NO") && !status_div_classes.contains("Status_OK") && !status_div_classes.contains("Status_IP")) {
                requirements.push(temp);
        }
    }
    return requirements;
}

function chooseCollegeMajorType() {
    const audit_header = document.querySelectorAll("div.audit-summary")[0].children[0].innerText;
    if (audit_header.match("COMPUTER SCIENCE: DATA SCIENCE") !== null) {
        return "DS";
    } else if (audit_header.match("COMPUTER ENGINEERING") !== null) {
        return "CE";
    } else {
        return "CS";
    }
}

export function retrieveDARS() {
    // TODO: Replace temp var with input from user
    const major_name = chooseCollegeMajorType(); // will result in what's on the page currently
    const finished_courses = getFinishedCourses(major_name);
    const required_courses = getRequiredCourses(major_name, finished_courses);
    return [finished_courses, required_courses];
}

