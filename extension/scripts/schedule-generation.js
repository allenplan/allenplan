import {isCeMajor, isDsMajor, planDarsSchedule} from './schedule.mjs';
import {getOfferings} from './offerings.js';
import {attachInstructorRatings, getRatings} from './ratings.js';
import winter2027Catalog from '../uw_cse_courses_winter_2027.json' with {type: 'json'};

const WINTER_2027_SECTIONS = new Map(
    winter2027Catalog.map((entry) => [entry.code, {
      sections: entry.sections,
      quiz_sections: entry.quiz_sections,
    }]),
);

const CATALOG_FILES = {
  ce: {
    catalog: ['uw_cse_courses.json', 'uw_ee_courses.json'],
    core: 'uw_ce_core_courses.json',
    fundamental: ['uw_ce_fundamental_courses.json'],
  },
  ds: {
    catalog: ['uw_cse_courses.json', 'uw_csed_courses.json'],
    core: 'uw_cse_core_courses.json',
    fundamental: ['uw_cse_fundamental_courses.json', 'uw_csed_fundamental_courses.json'],
  },
  cse: {
    catalog: ['uw_cse_courses.json'],
    core: 'uw_cse_core_courses.json',
    fundamental: ['uw_cse_fundamental_courses.json'],
  },
};

/**
 * Fetches a bundled JSON catalog file from the extension package.
 * @param {string} path Relative path to a bundled JSON file.
 * @return {!Promise<!Array<!Object>>} Parsed catalog entries.
 */
async function loadCatalog(path) {
  const response = await fetch(chrome.runtime.getURL(`data/${path}`));
  if (!response.ok) throw new Error('Unable to load the course catalog.');
  return response.json();
}

/**
 * Loads bundled catalogs and generates a schedule with the selected preferences.
 * Course offerings come from the local cache (or the bundled copy) without
 * waiting on the network. If they can't be loaded, the plan isn't restricted
 * by the teaching schedule. Instructor ratings are read the same way and only
 * added for display.
 * @param {!Array<!Array<!Object>>} audit Saved DARS result.
 * @param {!Object=} options Course limit, desired courses, and optional major.
 * @return {!Promise<!Object>} Recommended courses and unresolved requirements.
 */
export async function generateFromAudit(audit, options = {}) {
  const computerEngineering = Boolean(options.computerEngineering) || isCeMajor(options.major);
  const familyKey = computerEngineering ? 'ce' : isDsMajor(options.major) ? 'ds' : 'cse';
  const family = CATALOG_FILES[familyKey];
  const [catalogs, coreCatalog, fundamentalCatalogs, offerings, ratings] = await Promise.all([
    Promise.all(family.catalog.map(loadCatalog)),
    loadCatalog(family.core),
    Promise.all(family.fundamental.map(loadCatalog)),
    getOfferings().catch(() => null),
    getRatings().catch(() => null),
  ]);
  const mergedCatalog = catalogs.flat().map((entry) => {
    const timing = WINTER_2027_SECTIONS.get(entry.code);
    return timing ? {...entry, ...timing} : entry;
  });
  const plan = planDarsSchedule(audit, mergedCatalog, coreCatalog, {
    ...options,
    fundamentalCatalog: fundamentalCatalogs.flat(),
    computerEngineering,
    offerings,
  });
  return {...plan, courses: attachInstructorRatings(plan.courses, ratings)};
}
