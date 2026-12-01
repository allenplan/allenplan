import {isCeMajor, isDsMajor, planDarsSchedule} from './schedule.mjs';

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
 * @param {!Array<!Array<!Object>>} audit Saved DARS result.
 * @param {!Object=} options Course limit, desired courses, and optional major.
 * @return {!Promise<!Object>} Recommended courses and unresolved requirements.
 */
export async function generateFromAudit(audit, options = {}) {
  const computerEngineering = Boolean(options.computerEngineering) || isCeMajor(options.major);
  const familyKey = computerEngineering ? 'ce' : isDsMajor(options.major) ? 'ds' : 'cse';
  const family = CATALOG_FILES[familyKey];
  const [catalogs, coreCatalog, fundamentalCatalogs] = await Promise.all([
    Promise.all(family.catalog.map(loadCatalog)),
    loadCatalog(family.core),
    Promise.all(family.fundamental.map(loadCatalog)),
  ]);
  return planDarsSchedule(audit, catalogs.flat(), coreCatalog, {
    ...options,
    fundamentalCatalog: fundamentalCatalogs.flat(),
    computerEngineering,
  });
}
