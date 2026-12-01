/**
 * @fileoverview Streams the teaching-schedule response through a minimal
 * hand-written scanner. It looks only at <tr>, <td>, </td> and <br> tags,
 * and only slices out text while inside a cell.
 *
 * HTMLRewriter was measured at 65–134 ms of CPU per parse in production
 * (one JS callback per tag and text chunk). This scanner stays near 2 ms,
 * keeping the cron under the 10 ms free-plan limit. It uses only
 * standard APIs, so the tests run this exact code in Node.
 */

import {TableCollector} from './offerings.js';

const LT = 60; // '<'
const SLASH = 47; // '/'
const LOWER = 0x20; // OR-ing this into an ASCII letter lowercases it.
const CHAR_B = 98;
const CHAR_D = 100;
const CHAR_R = 114;
const CHAR_T = 116;

/**
 * @param {string} tag Full start tag, e.g. '<td class="x" colspan="5">'.
 * @param {string} name Attribute name.
 * @return {?string}
 */
function attribute(tag, name) {
  const at = tag.indexOf(` ${name}="`);
  if (at === -1) return null;
  const start = at + name.length + 3;
  return tag.slice(start, tag.indexOf('"', start));
}

/**
 * Whether the character after a tag name ends the name ('>', '/', or whitespace).
 * @param {number} code
 * @return {boolean}
 */
function endsName(code) {
  return code === 62 || code === SLASH || code <= 32;
}

/**
 * Feeds the tags and text in html[from, html.length) to the collector.
 * @param {string} html
 * @param {!TableCollector} collector
 * @param {number} from
 * @return {number} Index of the first unconsumed character. It is less than
 *     html.length only when the input ends partway through a tag.
 */
export function scanHtml(html, collector, from) {
  let i = from;
  while (i < html.length && !collector.done) {
    const lt = html.indexOf('<', i);
    const textEnd = lt === -1 ? html.length : lt;
    if (textEnd > i && collector.inCell) collector.text(html.slice(i, textEnd));
    if (lt === -1) return html.length;
    const gt = html.indexOf('>', lt);
    if (gt === -1) return lt; // Incomplete tag: wait for more input.
    i = gt + 1;

    const closing = html.charCodeAt(lt + 1) === SLASH;
    const n = lt + (closing ? 2 : 1);
    const c0 = html.charCodeAt(n) | LOWER;
    const c1 = html.charCodeAt(n + 1) | LOWER;
    if (!endsName(html.charCodeAt(n + 2))) continue;
    if (c0 === CHAR_T && c1 === CHAR_D) {
      if (closing) {
        collector.endCell();
      } else {
        const tag = html.slice(lt, gt);
        collector.startCell(attribute(tag, 'class'), attribute(tag, 'colspan'));
      }
    } else if (!closing && c0 === CHAR_T && c1 === CHAR_R) {
      collector.startRow();
    } else if (!closing && c0 === CHAR_B && c1 === CHAR_R) {
      collector.lineBreak();
    }
  }
  return i;
}

/**
 * Reads the response until the first grad course, then cancels the download.
 * Everything before <table> (the <head>, ~5 KB of CSS) is skipped unscanned.
 * @param {!Response} response 200 response for the teaching-schedule page.
 * @return {!Promise<!Array<!Array<!Object>>>} Raw rows for rowsToOfferings().
 */
export async function parseTeachingResponse(response) {
  const collector = new TableCollector();
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let inTable = false;
  while (!collector.done) {
    const {value, done} = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, {stream: true});
    let from = 0;
    if (!inTable) {
      const table = buffer.indexOf('<table');
      if (table === -1) {
        buffer = buffer.slice(-6); // '<table' may straddle two chunks.
        if (done) break;
        continue;
      }
      inTable = true;
      from = table;
    }
    buffer = buffer.slice(scanHtml(buffer, collector, from));
    if (done) break;
  }
  await reader.cancel();
  return collector.finish();
}
