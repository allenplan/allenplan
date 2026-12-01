/**
 * @fileoverview Worker entry point: a daily cron refresh, plus HTTP routes.
 */

import {parseTeachingResponse} from './parse-html.js';
import {DEFAULT_USER_AGENT, refresh} from './refresh.js';
import {handleRequest} from './serve.js';

/**
 * @param {!Object} env
 * @param {!Date=} now
 * @param {boolean=} force Skip the conditional GET and always re-parse.
 * @return {!Promise<!Object>}
 */
function runRefresh(env, now = new Date(), force = false) {
  return refresh({
    kv: env.OFFERINGS,
    fetch: (url, init) => fetch(url, init),
    parse: parseTeachingResponse,
    now,
    userAgent: env.USER_AGENT || DEFAULT_USER_AGENT,
    force,
  });
}

export default {
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runRefresh(env, new Date(controller.scheduledTime))
        .then((status) => console.log(JSON.stringify(status))));
  },

  fetch(request, env) {
    return handleRequest(request, env, {runRefresh: (force) => runRefresh(env, new Date(), force)});
  },
};
