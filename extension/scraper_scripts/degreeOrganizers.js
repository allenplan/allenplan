/**
 * Holds all requirement organizing functions that the DARS scraper uses to get an approximate requirement list for the major
 */

/**
 * Interface to choose which requirement function to use depending on the major
 * @param {string} major_name the major that is chosen to search for courseTypes
 * @param {NodeList} required the approximate list of classes that the parseDARSDocumentRequirements from ../darsScraper.js returned
 * @returns a new Course list of required courses that removed already completed classes from the required list
 */
export function returnRequiredOrganizer(major_name, required) {
    switch (major_name) {
        case "DS":
            return ArtsAndSciencesOrganizer(required).concat(TSCIRequirementsOrganizer(required));
        case "CE":
            return EngineeringOrganizer(required).concat(CERequirementsOrganizer(required));
        default:
            return ArtsAndSciencesOrganizer(required).concat(CSRequirementsOrganizer(required));
    }
}

/**
 * Determines what incomplete requirements per section the user has by reading classes.
 * Requires that the Node API is available to use from the browser
 * @param {!Array<!Object>} requirements A list of arrays that contains the course name, the type, and its credits
 * @requires requirements has to have each div have an offsetParent whose classList is a requirement by a degree
 * @returns list of Courses or placeholder courses that the user needs to take
 */
function CSRequirementsOrganizer(requirements) {
    let course_list = [];
    for (let i = 0; i < requirements.length; i++) {
        const offsetParentClassList = requirements[i].offsetParent.classList;
        const text = requirements[i].innerText;
        const category_num = getCategoryNum(text);
        const credits_amt = getCreditsAmt(text);
        const course_amt = getCourseAmt(text);
        if (offsetParentClassList.contains("CSCIELEC") || offsetParentClassList.contains("CSCI-ELEC")) {
            // TODO: make it so that it adds classes on a case by case basis
            console.log("HERE HERE ", category_num);
            switch (category_num) {
                // matches order in DARS of the subrequirements
                case 1:
                    console.log(course_amt, " ", requirement[i]);
                    for (let j = 0; j < course_amt; j++) {
                        course_list.push(["CSE 4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    }
                    break;
                case 2:
                    for (let j = 0; j < course_amt; j++) {
                        course_list.push(["CSE 3XX/4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    }
                    break;
                case 3:
                    course_list.push(["CSE 3XX/4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    break;
                case 4: // TODO: electives list, will need adjustment to be accurate with credit count. assuming 4 credit
                    //course_list.push(["XXX", "CSE", 5, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#electives"]);
                    break;
                default:
                    console.log(offsetParentClassList, category_num);
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }
        } else if (offsetParentClassList.contains("CSCICORE")) {
            switch (category_num) {
                case 1:
                    // check for CSE 143 while clearing this
                    course_list.push(["CSE 123", "CSE", 4, "required"]);
                    break;
                case 2:
                    course_list.push(["CSE 311", "CSE", 4, "required"]);
                    course_list.push(["CSE 312", "CSE", 4, "required"]);
                    break;
                case 3:
                    course_list.push(["CSE 331", "CSE", 4, "required"]);
                    course_list.push(["CSE 332", "CSE", 4, "required"]);
                    break;
                case 4:
                    course_list.push(["CSE 351", "CSE", 4, "required"]);
                    break;
                default:
                    console.log(offsetParentClassList, category_num);
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }

        } else if (offsetParentClassList.contains("CS-MATH") && requirements[i].innerText.match("OR (\)") === null) {
            // Check in filter if MATH 134 and 135 has been completed
            course_list.push(["MATH 124", "CS-MATH", 5, "alternative: MATH 134"]);
            course_list.push(["MATH 125", "CS-MATH", 5, "alternative: MATH 135"]);
            // check if MATH 136 has been completed for both
            course_list.push(["MATH 126", "CS-MATH", 5, "alternative: MATH 136"]);
            course_list.push(["MATH 208", "CS-MATH", 3, "alternative: MATH 136"]);
        } else if (requirements[i].classList.contains("CSCI-NS")) {
            course_list.push(["XXX", "CS-NSc", 5, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#cs-natural-science"]);
        }
    }
    return course_list;
}/**
 * Determines what incomplete requirements per section the user has by reading classes.
 * Requires that the Node API is available to use from the browser
 * @param {!Array<!Object>} requirements A list of arrays that contains the course name, the type, and its credits
 * @requires requirements has to have each div have an offsetParent whose classList is a requirement by a degree
 * @returns list of Courses or placeholder courses that the user needs to take
 */
function TSCIRequirementsOrganizer(requirements) {
    let course_list = [];
    for (let i = 0; i < requirements.length; i++) {
        const offsetParentClassList = requirements[i].offsetParent.classList;
        if (offsetParentClassList.contains("TSCIDATA") || offsetParentClassList.contains("TSCI-DATA")) {
            let text = requirements[i].innerText;
            let category_num = getCategoryNum(text);
            // TODO: make it so that it adds classes on a case by case basis
            switch (category_num) {
                // matches order in DARS of the subrequirements
                case 1:
                    course_list.push(["CSE 421", "CSE", 3, "required"]);
                    course_list.push(["CSE 444", "CSE", 4, "required"]);
                    course_list.push(["CSE 446", "CSE", 4, "required"]);
                    course_list.push(["CSE 442", "CSE", 4, "required"]);
                    break;
                case 2:
                    course_list.push(["CSE 4XX", "CSE", 4, "CSE 427, 455, 484, 447 : https://www.cs.washington.edu/academics/undergraduate/degree-requirements/#data-science"]);
                    break;
                case 3:
                    course_list.push(["CSE 3XX/4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    break;
                case 4:
                    course_list.push(["CSE 3XX/4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    break;
                default: // suppress to handle electives later
                    console.log(offsetParentClassList, category_num);
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }
        } else if (offsetParentClassList.contains("CSCICORE")) {
            let text = requirements[i].innerText;
            let category_num = getCategoryNum(text);
            switch (category_num) {
                case 1:
                    // check for CSE 143 while clearing this
                    course_list.push(["CSE 123", "CSE", 4, "required"]);
                    break;
                case 2:
                    course_list.push(["CSE 311", "CSE", 4, "required"]);
                    course_list.push(["CSE 312", "CSE", 4, "required"]);
                    break;
                case 3:
                    course_list.push(["CSE 331", "CSE", 4, "required"]);
                    course_list.push(["CSE 332", "CSE", 4, "required"]);
                    break;
                case 4:
                    course_list.push(["CSE 351", "CSE", 4, "required"]);
                    break;
                default:
                    console.log(offsetParentClassList, category_num);
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }

        } else if (offsetParentClassList.contains("CS-MATH") && requirements[i].innerText.match("OR (\)") === null) {
            // Check in filter if MATH 134 and 135 has been completed
            course_list.push(["MATH 124", "CS-MATH", 5, "alternative: MATH 134"]);
            course_list.push(["MATH 125", "CS-MATH", 5, "alternative: MATH 135"]);
            // check if MATH 136 has been completed for both
            course_list.push(["MATH 126", "CS-MATH", 5, "alternative: MATH 136"]);
            course_list.push(["MATH 208", "CS-MATH", 3, "alternative: MATH 136"]);
        } else if (requirements[i].classList.contains("CSCI-NS")) {
            course_list.push(["XXX", "CS-NSc", 5, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#cs-natural-science"]);
        } else if (offsetParentClassList.contains("TSCI-SOC")) {
            course_list.push(["SOC 225", "TSCI-SOC", 5, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#cs-natural-science"]);
        } else {
            console.log("Else: ", requirements[i]);
            console.log(offsetParentClassList);
            continue;
        }
    }
    return course_list;
}
function CERequirementsOrganizer(requirements) {
    let course_list = [];
    for (let i = 0; i < requirements.length; i++) {
        const offsetParentClassList = requirements[i].offsetParent.classList;
        if (offsetParentClassList.contains("TCE-EL") || offsetParentClassList.contains("TCEEL")) {
            let text = requirements[i].innerText;
            let category_num = getCategoryNum(text);
            let course_amt = getCourseAmt(text);
            // TODO: make it so that it adds classes on a case by case basis
            switch (category_num) {
                // matches order in DARS of the subrequirements
                case 1:
                    for (let j = 0; j < course_amt; j++) {
                        course_list.push(["CSE 4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    }
                    break;
                case 2:
                    for (let j = 0; j < course_amt; j++) {
                        course_list.push(["CSE 4XX", "CE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#ce-electives"]);
                    }
                    break;
                case 3:
                    if (course_amt == 2) {
                        course_list.push(["CSE 3XX/4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    }
                    course_list.push(["CSE 3XX/4XX", "CSE", 4, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#core"]);
                    break;
                case 4: // capstone case
                    course_list.push(["CSE 4XX", "CSE", 5, "MUST BE A CAPSTONE : https://www.cs.washington.edu/academics/undergraduate/degree-requirements/capstones/"]);
                    break;
                default:
                    console.log(offsetParentClassList, "default");
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }
        } else if (offsetParentClassList.contains("CE-CORE") || offsetParentClassList.contains("CECORE")) {
            let text = requirements[i].innerText;
            let category_num = getCategoryNum(text);
            switch (category_num) {
                case 1:
                    course_list.push(["CSE 123", "CSE", 4, "required"]);
                    break;
                case 2:
                    let course_amt = getCourseAmt(text);
                    if (course_amt == 2) {
                        course_list.push(["CSE 311", "CSE", 4, "required"]);
                    }
                    course_list.push(["CSE 312", "CSE", 4, "required"]);
                    break;
                case 3:
                    course_list.push(["CSE 332", "CSE", 4, "required"]);
                    break;
                case 4:
                    // filter these classes
                    course_list.push(["CSE 351", "CSE", 4, "required"]);
                    course_list.push(["CSE 369", "CSE", 4, "required"]);
                    course_list.push(["CSE 371", "CSE", 5, "alternative: E E 371"]);
                    break;
                case 5:
                    course_list.push(["E E 205", "CE", 4, "alternative: E E 215"]);
                default:
                    console.log(offsetParentClassList, "default");
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }

        } else if (offsetParentClassList.contains("CE-MAT124") && requirements[i].innerText.match("OR (\)") === null) {
            let text = requirements[i].innerText;
            let category_num = getCategoryNum(text);
            let previous_sibling = requirements[i];
            while (previous_sibling.previousElementSibling !== null) {
                previous_sibling = previous_sibling.previousElementSibling;
            }
            let honors_boolean = false;
            if (previous_sibling.children[0].classList.contains("Status_OK")) {
                honors_boolean = previous_sibling.innerText.match("MATH 134") !== null;
            }
            switch (category_num) {
                case 1:
                    course_list.push(["MATH 124", "CE-MATH", 5, "alternative: MATH 134"]);
                    break;
                case 2:
                    if (honors_boolean) {
                        course_list.push(["MATH 135", "CE-MATH", 5, "required"]);
                    } else {
                        course_list.push(["MATH 125", "CE-MATH", 5, "required"]);
                    }
                    break;
                case 3:
                    if (honors_boolean) {
                        course_list.push(["MATH 136", "CE-MATH", 5, "required"]);
                    } else {
                        course_list.push(["MATH 126", "CE-MATH", 5, "required"]);
                    }
                    break;
                case 4:
                    if (!honors_boolean) {
                        course_list.push(["MATH 208", "CE-MATH", 3, "alternative: MATH 136"]);
                    }
                    break;
                default:
                    console.log(offsetParentClassList, "default");
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }
        }
    }
    return course_list;
}
// College Organizers //
function ArtsAndSciencesOrganizer(requirements) {
    let course_list = [];
    for (let i = 0; i < requirements.length; i++) {
        const offsetParentClassList = requirements[i].offsetParent.classList;
        if (offsetParentClassList.contains("A&SA&HY")) {
            const text = requirements[i].offsetParent.innerText;
            let credits_amt = getCreditsAmt(text);
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "A&H", credits_amt, "required"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "A&H", 5, "required"]);
                    credits_amt -= 5;
                }

            }
        } else if (offsetParentClassList.contains("A&SSSCY")) {
            const text = requirements[i].offsetParent.innerText;
            let credits_amt = getCreditsAmt(text);
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "SSc", credits_amt, "required"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "SSc", 5, "required"]);
                    credits_amt -= 5;
                }

            }
        } else if (offsetParentClassList.contains("A&SNSCY")) {
            const text = requirements[i].offsetParent.innerText;
            let credits_amt = getCreditsAmt(text);
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "NSc", credits_amt, "required"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "NSc", 5, "required"]);
                    credits_amt -= 5;
                }

            }
        } else if (offsetParentClassList.contains("ENGLCOMP")) {
            course_list.push(["XXX", "C", 5, "required"]);
        } else if (offsetParentClassList.contains("FORLANG")) {
            if (course_list.some(subArray => subArray.includes("FORLANG"))) {
                continue;
            } else {
                course_list.push(["XXX", "FORLANG", 15, "https://advising.uw.edu/degree-overview/general-education/foreign-language/"]);
            }
        } else if (offsetParentClassList.contains("RSN")) {
            course_list.push(["XXX", "RSN", 5, "required"]);
        } else if (offsetParentClassList.contains("WRITING")) {
            const text = requirements[i].offsetParent.innerText;
            let credits_amt = getCreditsAmt(text);
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "W", credits_amt, "required"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "W", 5, "required"]);
                    credits_amt -= 5;
                }

            }
        } else if (offsetParentClassList.contains("DIVERSITY")) {
            course_list.push(["XXX", "DIV", 5, "required"]);
        } else {
            console.log("Else: ", requirements[i]);
            console.log(offsetParentClassList);
            continue;
        }
    }
    // Areas of Inquiry, minimum 75 calculation, still broken
    const progress_spans = document.querySelector("div.AOISUM75").children[2].children[0].children;
    let AOI_needed;
    switch (progress_spans.length) {
        // order goes as: earned, in-progress, needs
        case 1:
            // Only needs or only earned (earned only means nothing needs to be done)
            if (progress_spans[0].className == "Needs") {
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
            }
            break;
        case 2:
            // In-progress and needs, earns and inprogress, or earned and needs (may be a Needs: 1 requirement)
            if (progress_spans[1].className == "inprogress" || progress_spans[1].innerText.match("requirement") !== null) {
                break;
            }
            try {
                console.log(progress_spans[1].lastElementChild.innerText);
                AOI_needed = parseInt(progress_spans[1].lastElementChild.innerText);
            } catch (error) {
                console.log(error);
                break;
            }
            if (AOI_needed <= 15) {
                while (AOI_needed > 0) {
                    if (AOI_needed >= 5) {
                        course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                        AOI_needed -= 5;
                    } else {
                        course_list.push(["XXX", "A&H/SSc/NSc", AOI_needed, "required"]);
                        AOI_needed = 0;
                    }
                }
            } else {
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
            }
            break;
        case 3:
            // earned, in-progress, and needs
            if (progress_spans[2].innerText.match("requirement") !== null) {
                //bleh
            }
            try {
                console.log(progress_spans[2].children);
                AOI_needed = parseInt(progress_spans[2].children[0].innerText);
            } catch (error) {
                console.log(error);
                break;
            }
            if (AOI_needed <= 15) {
                while (AOI_needed > 0) {
                    if (AOI_needed >= 5) {
                        course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                        AOI_needed -= 5;
                    } else {
                        course_list.push(["XXX", "A&H/SSc/NSc", AOI_needed, "required"]);
                        AOI_needed = 0;
                    }
                }
            } else {
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
                course_list.push(["XXX", "A&H/SSc/NSc", 5, "required"]);
            }
            break;

    }
    return course_list;
}
function EngineeringOrganizer(requirements) {
    let course_list = [];
    for (let i = 0; i < requirements.length; i++) {
        const offsetParentClassList = requirements[i].offsetParent.classList;
        const text = requirements[i].offsetParent.innerText;
        const category_num = getCategoryNum(text);
        const credits_amt = getCreditsAmt(text);
        if (offsetParentClassList.contains("CE-WRITE") || offsetParentClassList.contains("CEWRITE")) {
            switch (category_num) {
                case 1:
                    course_list.push(["XXX", "C", 5, "required"]);
                    break;
                case 2:
                    let credits_amt = getCourseAmt(text);
                    while (credits_amt > 0) {
                        if (credits_amt < 5) {
                            course_list.push(["XXX", "C/W", credits_amt, "required"]);
                            credits_amt = 0;
                        } else {
                            course_list.push(["XXX", "C/W", 5, "required"]);
                            credits_amt -= 5;
                        }
                    }
                    break;
                default:
                    console.log(offsetParentClassList, "default");
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }
        } else if (offsetParentClassList.contains("DIVERSITY")) {
            course_list.push(["XXX", "DIV", 5, "required"]);
        } else if (offsetParentClassList.contains("ENGR-A&H") || offsetParentClassList.contains("ENGRA&H")) {
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "A&H", credits_amt, "required"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "A&H", 5, "required"]);
                    credits_amt -= 5;
                }

            }
        } else if (offsetParentClassList.contains("ENGR-SSC") || offsetParentClassList.contains("ENGRSSC")) {
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "SSc", credits_amt, "required"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "SSc", 5, "required"]);
                    credits_amt -= 5;
                }

            }
        } else if (offsetParentClassList.contains("ENGRAOI10") || offsetParentClassList.contains("ENGR-AOI10")) {
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "A&H/SSc", credits_amt, "required"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "A&H/SSc", 5, "required"]);
                    credits_amt -= 5;
                }
            }
        } else if (offsetParentClassList.contains("CE-MAT124") || offsetParentClassList.contains("CEMAT124")) {
            const text = requirements[i].innerText;
            const category_num = getCategoryAmt(text);
            switch (category_num) {
                case 1:
                    course_list.push(["MATH 124", "CE-MATH", 5, "required"]);
                    break;
                case 2:
                    // check if this should be replaced with 135 in filter
                    course_list.push(["MATH 125", "CE-MATH", 5, "required"]);
                    break;
                case 3:
                    // check if this should be replaced with 136 in filter
                    course_list.push(["MATH 126", "CE-MATH", 5, "required"]);
                    break;
                case 4:
                    // check if this should be replaced with 136 in filter
                    course_list.push(["MATH 208", "CE-MATH", 3, "required"]);
                    break;
                default:
                    console.log(offsetParentClassList, "default");
                    break;
                // throw new Error("Entered CSIC Core and got a number subcategory that does not exist: " + category_num);
            }
        } else if (offsetParentClassList.contains("CE-SCI-R") || offsetParentClassList.contains("CESCI-R")) {
            const category_num = getCategoryNum(requirements[i].innerText);
            switch (category_num) {
                case 1:
                    course_list.push(["PHYS 121", "CE-SCI", 5, "alternative: PHYS 141"]);
                    break;
                case 2:
                    if (requirements[i].parentElement.firstElementChild.innerText.match("PHYS 141") !== null && !requirements[i].parentElement.firstElementChild.children[0].classList.contains("Status_NO")) {
                        course_list.push(["PHYS 142", "CE-SCI", 5, "required"]);
                    } else {
                        course_list.push(["PHYS 122", "CE-SCI", 5, "required"]);
                    }
                    break;
                default:
                    console.log(offsetParentClassList, "default");
                    break;
            }
        } else if (requirements[i].classList.contains("CE-SCI-EL") || requirements[i].classList.contains("CESCI-EL")) {
            // Need to check div-audit-requirement for CE-SCI-EL (not div-subrequirement)
            let text = requirements[i].innerText;
            let credits_amt = getCreditsAmt(text);
            while (credits_amt > 0) {
                if (credits_amt < 5) {
                    course_list.push(["XXX", "NSc", credits_amt, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#ce-natural-science"]);
                    credits_amt = 0;
                } else {
                    course_list.push(["XXX", "NSc", 5, "https://www.cs.washington.edu/academics/undergraduate/degree-requirements/courses/#ce-natural-science"]);
                    credits_amt -= 5;
                }
            }
        } else {
            console.log("Else: ", requirements[i]);
            console.log(offsetParentClassList);
            continue;
        }
    }
    return course_list;
}

function getCategoryNum(innerText) {
    let category_num = -1;
    let temp;
    try {
        temp = innerText.match("[0-9] (\)");
        if (temp === null) {
            console.log("Category: ", innerText);
            return category_num;
        }
        category_num = parseInt(innerText.charAt(temp.index));
    } catch (error) {
        console.log("Category: ", innerText, error);
        return category_num;
    }
    return category_num;
}

function getCreditsAmt(innerText) {
    let credits_amt = -1;
    let temp;
    try {
        temp = innerText.match("Needs: [0-9]+ credits");
        if (temp === null) {
            console.log("Credits: ", innerText);
            return credits_amt;
        }
        credits_amt = parseInt(temp[0].substring("Needs: ".length));
    } catch (error) {
        console.log("Credits: ", innerText, error);
        return credits_amt;
    }
    return credits_amt;
}

function getCourseAmt(innerText) {
    let course_amt = -1;
    let temp;
    try {
        temp = innerText.match("Needs: [0-9]+ course");
        if (temp === null) {
            console.log("Course: ", innerText);
            return course_amt;
        }
        course_amt = parseInt(temp[0].substring("Needs: ".length));
    } catch (error) {
        console.log("Course: ", innerText, error);
        return course_amt;
    }
    return course_amt;
}

