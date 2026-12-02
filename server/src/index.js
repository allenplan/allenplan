/**
 * @fileoverview Worker entry point: a daily offerings cron, a weekly ratings
 * cron, plus HTTP routes.
 */

import {INSTRUCTOR_OVERRIDES} from './instructor-overrides.js';
import {parseTeachingResponse} from './parse-html.js';
import {RATINGS_CRON, refreshRatings} from './ratings-refresh.js';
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

/**
 * @param {!Object} env
 * @param {!Date=} now
 * @return {!Promise<!Object>}
 */
function runRatingsRefresh(env, now = new Date()) {
  return refreshRatings({
    kv: env.OFFERINGS,
    fetch: (url, init) => fetch(url, init),
    overrides: INSTRUCTOR_OVERRIDES,
    now,
    userAgent: env.USER_AGENT || DEFAULT_USER_AGENT,
  });
}

export default {
  async scheduled(controller, env, ctx) {
    const now = new Date(controller.scheduledTime);
    const job = controller.cron === RATINGS_CRON ? runRatingsRefresh(env, now) : runRefresh(env, now);
    ctx.waitUntil(job.then((status) => console.log(JSON.stringify({cron: controller.cron, ...status}))));
  },

  fetch(request, env) {
    return handleRequest(request, env, {
      runRefresh: (force) => runRefresh(env, new Date(), force),
      runRatingsRefresh: () => runRatingsRefresh(env),
    });
  },
};
