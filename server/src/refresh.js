/**
 * @fileoverview The daily refresh. Dependencies are injected so the whole
 * flow runs under `node --test` with a fake KV, fetch and parser.
 *
 * Cost per run on a normal day (page unchanged): 1 HEAD (404) + 1 conditional
 * GET (304, 0 bytes), 1 KV read, 1 KV write (status). There's no parsing.
 */

import {
  academicYear, rowsToOfferings, sha256Hex, shiftYear, teachingUrl, validateOfferings,
} from './offerings.js';

export const DATA_KEY = 'offerings:v1';
/**
 * Bump whenever parsing or the output format changes. A stored copy from an
 * older parser skips the conditional GET, so a deploy re-parses on the next run
 * even if the page itself hasn't changed.
 */
export const PARSER_VERSION = 1;
export const STATUS_KEY = 'status:v1';
export const DEFAULT_USER_AGENT = 'AllenPlan-offerings/1.0';

/**
 * Uses next academic year's page as soon as it is published (usually spring),
 * because students plan the upcoming Autumn/Winter/Spring.
 * @param {!Date} now
 * @param {function(string, !Object): !Promise<!Response>} fetchFn
 * @param {string} userAgent
 * @return {!Promise<string>}
 */
async function pickYear(now, fetchFn, userAgent) {
  const current = academicYear(now);
  const next = shiftYear(current, 1);
  try {
    const head = await fetchFn(teachingUrl(next), {
      method: 'HEAD', headers: {'User-Agent': userAgent},
    });
    if (head.ok) return next;
  } catch {
    // Network error: fall back to the current year.
  }
  return current;
}

/**
 * Fetches the schedule if it changed, parses, validates and stores it.
 * Bad or failed runs never overwrite the last good data.
 * @param {{
 *   kv: !Object,
 *   fetch: function(string, !Object): !Promise<!Response>,
 *   parse: function(!Response): !Promise<!Array<!Array<!Object>>>,
 *   now: (!Date|undefined),
 *   userAgent: (string|undefined),
 *   force: (boolean|undefined),
 * }} deps
 * @return {!Promise<!Object>} Status record (also written to STATUS_KEY).
 */
export async function refresh({
  kv, fetch, parse, now = new Date(), userAgent = DEFAULT_USER_AGENT, force = false,
}) {
  const status = {checkedAt: now.toISOString()};
  try {
    const previous = (await kv.getWithMetadata(DATA_KEY))?.metadata ?? null;
    const year = await pickYear(now, fetch, userAgent);
    const url = teachingUrl(year);
    status.year = year;

    const headers = {'User-Agent': userAgent};
    if (!force && previous?.url === url && previous.parserVersion === PARSER_VERSION) {
      if (previous.etag) headers['If-None-Match'] = previous.etag;
      if (previous.lastModified) headers['If-Modified-Since'] = previous.lastModified;
    }
    const response = await fetch(url, {headers});

    if (response.status === 304) {
      await response.body?.cancel();
      Object.assign(status, {result: 'not-modified', hash: previous.hash});
    } else if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GET ${url} returned ${response.status}`);
    } else {
      const offerings = rowsToOfferings(await parse(response));
      const problems = validateOfferings(offerings, year);
      if (problems.length) throw new Error(`Validation failed: ${problems.join('; ')}`);

      const lastModified = response.headers.get('Last-Modified');
      const body = JSON.stringify({
        schemaVersion: 1,
        year,
        sourceUrl: url,
        sourceLastModified: lastModified ? new Date(lastModified).toISOString() : null,
        courses: offerings.courses,
      });
      const hash = await sha256Hex(body);
      // Store the page's validators with the data so tomorrow's GET can be a 304.
      await kv.put(DATA_KEY, body, {
        metadata: {
          url, year, hash, parserVersion: PARSER_VERSION, updatedAt: status.checkedAt,
          etag: response.headers.get('ETag'), lastModified,
        },
      });
      Object.assign(status, {
        result: hash === previous?.hash ? 'unchanged' : 'updated',
        hash, courses: offerings.courses.length,
      });
    }
  } catch (error) {
    status.result = 'error';
    status.error = String(error?.message ?? error);
  }
  await kv.put(STATUS_KEY, JSON.stringify(status));
  return status;
}
