/**
 * @fileoverview Refreshes the extension's bundled fallback copy of the offerings
 * (extension/data/uw_cse_offerings.json) from the deployed Worker.
 * Usage: npm run export-bundled [-- <offerings url>]
 */

import fs from 'node:fs/promises';

const url = process.argv[2] ??
    'https://allenplan-offerings.baden-schroeder.workers.dev/v1/offerings.json';
const target = new URL('../../extension/data/uw_cse_offerings.json', import.meta.url);

const response = await fetch(url, {cache: 'no-store'});
if (!response.ok) throw new Error(`GET ${url} returned ${response.status}`);
const data = await response.json();
if (data.schemaVersion !== 1 || !Array.isArray(data.courses) || data.courses.length < 60) {
  throw new Error('Response does not look like offerings data; not writing.');
}
await fs.writeFile(target, `${JSON.stringify(data)}\n`);
console.log(`Wrote ${data.courses.length} courses for ${data.year} to ${target.pathname}`);
