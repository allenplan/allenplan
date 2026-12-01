/**
 * @fileoverview HTTP routes. Serving is a KV read (edge-cached for an hour)
 * plus header work, with no parsing, so nearly all CPU and quota is left
 * for later features such as RateMyProfessor lookups.
 *
 *   GET  /v1/offerings.json  offerings data (ETag, 304s, CORS *)
 *   GET  /v1/status          last refresh result, for debugging
 *   POST /v1/refresh         run a refresh now (Authorization: Bearer $REFRESH_TOKEN);
 *                            add ?force=1 to ignore the page's ETag and re-parse
 */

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
 * @param {!Request} request
 * @param {{OFFERINGS: !Object, REFRESH_TOKEN: (string|undefined)}} env
 * @param {{runRefresh: function(boolean): !Promise<!Object>}} actions
 * @return {!Promise<!Response>}
 */
export async function handleRequest(request, env, {runRefresh}) {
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

  if (pathname === '/v1/offerings.json' && (method === 'GET' || method === 'HEAD')) {
    const {value, metadata} =
        await env.OFFERINGS.getWithMetadata(DATA_KEY, {type: 'text', cacheTtl: 3600});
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
    return new Response(method === 'HEAD' ? null : value, {status: 200, headers});
  }

  if (pathname === '/v1/status' && method === 'GET') {
    const [status, data] = await Promise.all([
      env.OFFERINGS.get(STATUS_KEY, {type: 'json'}),
      env.OFFERINGS.getWithMetadata(DATA_KEY, {type: 'stream'}),
    ]);
    await data.value?.cancel();
    const {etag, lastModified, ...stored} = data.metadata ?? {};
    return json({lastRun: status, stored: data.metadata ? stored : null}, 200,
        {'Cache-Control': 'no-store'});
  }

  if (pathname === '/v1/refresh' && method === 'POST') {
    if (!env.REFRESH_TOKEN ||
        !(await secretMatches(request.headers.get('Authorization'), `Bearer ${env.REFRESH_TOKEN}`))) {
      return json({error: 'Unauthorized'}, 401);
    }
    return json(await runRefresh(searchParams.get('force') === '1'), 200, {'Cache-Control': 'no-store'});
  }

  return json({error: 'Not found'}, 404);
}
