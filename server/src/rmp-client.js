/**
 * @fileoverview Minimal client for RateMyProfessors' GraphQL endpoint (the
 * one its own website uses). AllenPlan has RMP's written permission to use
 * this data for UW course planning.
 *
 * Requests are sequential and few: one per department, plus one for any
 * manually mapped professors outside those departments.
 */

export const RMP_GRAPHQL_URL = 'https://www.ratemyprofessors.com/graphql';
/** University of Washington (Seattle) on RMP. Bothell and Tacoma are separate schools. */
export const UW_SCHOOL_ID = 1530;
/** The fixed credentials RMP's own web client sends ("test:test"). Not a secret. */
const RMP_AUTHORIZATION = 'Basic dGVzdDp0ZXN0';

const TEACHER_FIELDS = 'legacyId firstName lastName department avgRating numRatings';

/**
 * RMP's global IDs are base64 of "<Type>-<legacyId>".
 * @param {string} type e.g. 'School', 'Department', 'Teacher'.
 * @param {number} id Legacy (numeric) ID.
 * @return {string}
 */
export function globalId(type, id) {
  return btoa(`${type}-${id}`);
}

/**
 * @param {{fetch: !Function, userAgent: string}} client
 * @param {string} query
 * @param {!Object} variables
 * @return {!Promise<!Object>} The `data` field.
 */
async function graphql({fetch, userAgent}, query, variables) {
  const response = await fetch(RMP_GRAPHQL_URL, {
    method: 'POST',
    headers: {
      'Authorization': RMP_AUTHORIZATION,
      'Content-Type': 'application/json',
      'User-Agent': userAgent,
    },
    body: JSON.stringify({query, variables}),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`RateMyProfessors returned ${response.status}`);
  }
  const json = await response.json();
  if (json.errors?.length) {
    throw new Error(`RateMyProfessors query failed: ${json.errors[0]?.message ?? 'unknown error'}`);
  }
  if (!json.data) throw new Error('RateMyProfessors response has no data.');
  return json.data;
}

const DEPARTMENT_QUERY = `query AllenPlanDepartment($q: TeacherSearchQuery!, $first: Int, $after: String) {
  newSearch { teachers(query: $q, first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    edges { node { ${TEACHER_FIELDS} } }
  } }
}`;

/**
 * Lists every teacher RMP files under one department at a school.
 * @param {{fetch: !Function, userAgent: string}} client
 * @param {{departmentId: number, schoolId: (number|undefined),
 *     pageSize: (number|undefined), maxPages: (number|undefined)}} options
 * @return {!Promise<!Array<!Object>>} Teacher records ({legacyId, firstName, ...}).
 */
export async function fetchDepartmentTeachers(client, {
  departmentId, schoolId = UW_SCHOOL_ID, pageSize = 1000, maxPages = 5,
}) {
  const teachers = [];
  let after = null;
  for (let page = 0; page < maxPages; page++) {
    const data = await graphql(client, DEPARTMENT_QUERY, {
      q: {
        text: '',
        schoolID: globalId('School', schoolId),
        departmentID: globalId('Department', departmentId),
      },
      first: pageSize,
      ...(after ? {after} : {}),
    });
    const result = data.newSearch?.teachers;
    if (!result || !Array.isArray(result.edges)) {
      throw new Error('RateMyProfessors teacher search has an unexpected format.');
    }
    teachers.push(...result.edges.map((edge) => edge?.node).filter(Boolean));
    if (!result.pageInfo?.hasNextPage) return teachers;
    after = result.pageInfo.endCursor;
  }
  return teachers;
}

/**
 * Looks up specific teachers (e.g. manual mappings outside the searched
 * departments) in a single request.
 * @param {{fetch: !Function, userAgent: string}} client
 * @param {!Array<number>} ids RMP legacy IDs.
 * @return {!Promise<!Array<!Object>>} The teachers RMP returned.
 */
export async function fetchTeachersById(client, ids) {
  const unique = [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0);
  if (unique.length === 0) return [];
  const fields = unique.map((id, i) =>
    `t${i}: node(id: "${globalId('Teacher', id)}") { ... on Teacher { ${TEACHER_FIELDS} } }`);
  const data = await graphql(client, `query AllenPlanTeachers { ${fields.join(' ')} }`, {});
  return Object.values(data).filter((teacher) => Number.isInteger(teacher?.legacyId));
}
