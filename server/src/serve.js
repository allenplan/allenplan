/**
 * @fileoverview HTTP routes. Serving is a KV read (edge-cached for an hour)
 * plus header work, with no parsing, so nearly all CPU and quota is left
 * for later features such as RateMyProfessor lookups.
 *
 *   GET  /v1/offerings.json  offerings data (ETag, 304s, CORS *)
 *   GET  /v1/ratings.json    RateMyProfessors ratings by instructor (same caching)
 *   GET  /v1/status          last refresh result of each job, for debugging
 *   POST /v1/refresh         run a refresh now (Authorization: Bearer $REFRESH_TOKEN);
 *                            add ?force=1 to ignore the page's ETag and re-parse,
 *                            or ?target=ratings to refresh the ratings instead
 */

import {RATINGS_KEY, RATINGS_STATUS_KEY} from './ratings-refresh.js';
import {DATA_KEY, STATUS_KEY} from './refresh.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'ETag',
};

/**
 * @param {*} data
 * @param {number=} status
 * @param {!Object=} headers
 * @return {!Response}
 */
function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {...CORS, 'Content-Type': 'application/json; charset=utf-8', ...headers},
  });
}

/**
 * @param {?string} header If-None-Match value.
 * @param {string} etag
 * @return {boolean}
 */
function etagMatches(header, etag) {
  if (!header) return false;
  return header.split(',').some((tag) => {
    const value = tag.trim().replace(/^W\//, '');
    return value === '*' || value === etag;
  });
}

/**
 * Compares secrets via their digests so the comparison time doesn't leak.
 * @param {?string} given
 * @param {string} expected
 * @return {!Promise<boolean>}
 */
async function secretMatches(given, expected) {
  if (!given) return false;
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map(
      (s) => crypto.subtle.digest('SHA-256', encoder.encode(s))));
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/**
 * Serves a stored JSON document with an ETag from its hash, 304s and CORS.
 * @param {!Request} request
 * @param {!Object} kv
 * @param {string} key
 * @return {!Promise<!Response>}
 */
async function serveStored(request, kv, key) {
  const {value, metadata} = await kv.getWithMetadata(key, {type: 'text', cacheTtl: 3600});
  if (value === null) return json({error: 'No data yet. The first refresh has not run.'}, 503);
  const etag = `"${metadata.hash}"`;
  const headers = {
    ...CORS,
    'ETag': etag,
    'Cache-Control': 'public, max-age=3600',
    'Content-Type': 'application/json; charset=utf-8',
  };
  if (etagMatches(request.headers.get('If-None-Match'), etag)) {
    return new Response(null, {status: 304, headers});
  }
  return new Response(request.method === 'HEAD' ? null : value, {status: 200, headers});
}

/**
 * @param {!Object} kv
 * @param {string} statusKey
 * @param {string} dataKey
 * @return {!Promise<{lastRun: ?Object, stored: ?Object}>} Without the stored body.
 */
async function jobStatus(kv, statusKey, dataKey) {
  const [lastRun, data] = await Promise.all([
    kv.get(statusKey, {type: 'json'}),
    kv.getWithMetadata(dataKey, {type: 'stream'}),
  ]);
  await data.value?.cancel();
  const {etag, lastModified, ...stored} = data.metadata ?? {};
  return {lastRun, stored: data.metadata ? stored : null};
}

/**
 * @param {!Request} request
 * @param {{OFFERINGS: !Object, REFRESH_TOKEN: (string|undefined)}} env
 * @param {{runRefresh: function(boolean): !Promise<!Object>,
 *     runRatingsRefresh: (function(): !Promise<!Object>|undefined)}} actions
 * @return {!Promise<!Response>}
 */
export async function handleRequest(request, env, {runRefresh, runRatingsRefresh}) {
  const {pathname, searchParams} = new URL(request.url);
  const {method} = request;

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...CORS,
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'If-None-Match',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  const readable = method === 'GET' || method === 'HEAD';
  if (pathname === '/v1/offerings.json' && readable) return serveStored(request, env.OFFERINGS, DATA_KEY);
  if (pathname === '/v1/ratings.json' && readable) return serveStored(request, env.OFFERINGS, RATINGS_KEY);

  if (pathname === '/v1/status' && method === 'GET') {
    const [offerings, ratings] = await Promise.all([
      jobStatus(env.OFFERINGS, STATUS_KEY, DATA_KEY),
      jobStatus(env.OFFERINGS, RATINGS_STATUS_KEY, RATINGS_KEY),
    ]);
    return json({...offerings, ratings}, 200, {'Cache-Control': 'no-store'});
  }

  if (pathname === '/v1/refresh' && method === 'POST') {
    if (!env.REFRESH_TOKEN ||
        !(await secretMatches(request.headers.get('Authorization'), `Bearer ${env.REFRESH_TOKEN}`))) {
      return json({error: 'Unauthorized'}, 401);
    }
    const target = searchParams.get('target') ?? 'offerings';
    if (target === 'ratings' && runRatingsRefresh) {
      return json(await runRatingsRefresh(), 200, {'Cache-Control': 'no-store'});
    }
    if (target !== 'offerings') return json({error: `Unknown refresh target "${target}"`}, 400);
    return json(await runRefresh(searchParams.get('force') === '1'), 200, {'Cache-Control': 'no-store'});
  }

  return json({error: 'Not found'}, 404);
}
