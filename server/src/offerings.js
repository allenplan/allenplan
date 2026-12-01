/**
 * @fileoverview Pure parsing for the CSE teaching schedule
 * (courses.cs.washington.edu/courses/cse000/time-sched/teachingYYYY-YYYY.html).
 * No Worker-only APIs here, so everything is testable with `node --test`.
 */

export const QUARTERS = ['Autumn', 'Winter', 'Spring'];
export const SCHEDULE_BASE =
    'https://courses.cs.washington.edu/courses/cse000/time-sched';

/** Undergrad course numbers. The page lists these before every grad section. */
const MIN_COURSE = 100;
const MAX_COURSE = 499;

const NAMED_ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: ' '};

/**
 * Decodes HTML entities (the scanner hands text over undecoded).
 * @param {string} text
 * @return {string}
 */
export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] === '#') {
      const hex = entity[1] === 'x' || entity[1] === 'X';
      const code = parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/**
 * Decodes entities and collapses whitespace (cells can span source lines).
 * @param {string} text
 * @return {string}
 */
export function cleanText(text) {
  return decodeEntities(text).replace(/\s+/g, ' ').trim();
}

/**
 * Returns the leading 3-digit course number of a code cell, or NaN.
 * @param {string} codeText e.g. '311', '481SYS', 'M 501', 'P590'.
 * @return {number}
 */
function leadingNumber(codeText) {
  const match = /^\D*(\d{3})/.exec(codeText);
  return match ? Number(match[1]) : NaN;
}

/**
 * Receives tag/text events in document order from the scanner in parse-html.js
 * and builds rows of raw cells. It sets `done` at the
 * first course numbered >= 500 so the caller can stop reading the response.
 */
export class TableCollector {
  constructor() {
    /** @type {!Array<!Array<{className: string, colspan: number, text: string}>>} */
    this.rows = [];
    this.done = false;
    this.cell_ = null;
  }

  /** Called on every `<tr>` start tag. */
  startRow() {
    if (this.done) return;
    if (this.isPastUndergrad_(this.rows.at(-1))) {
      this.rows.pop();
      this.done = true;
      return;
    }
    this.rows.push([]);
    this.cell_ = null;
  }

  /**
   * Called on every `<td>` start tag. A new cell starts on each `<td>`,
   * because the source sometimes leaves `</td>` out.
   * @param {?string} className
   * @param {?string} colspan
   */
  startCell(className, colspan) {
    if (this.done || this.rows.length === 0) return;
    this.cell_ = {className: className ?? '', colspan: Number(colspan) || 1, text: ''};
    this.rows.at(-1).push(this.cell_);
  }

  /** @return {boolean} Whether text would be kept right now. */
  get inCell() {
    return this.cell_ !== null && !this.done;
  }

  /** Called on every `</td>` end tag. */
  endCell() {
    this.cell_ = null;
  }

  /** @param {string} chunk Raw (undecoded) text chunk. */
  text(chunk) {
    if (!this.done && this.cell_) this.cell_.text += chunk;
  }

  /** Called on `<br>`. */
  lineBreak() {
    this.text(' ');
  }

  /** @return {!Array<!Array<!Object>>} The collected rows. */
  finish() {
    if (!this.done && this.isPastUndergrad_(this.rows.at(-1))) this.rows.pop();
    this.done = true;
    return this.rows;
  }

  /**
   * @param {!Array<!Object>|undefined} row
   * @return {boolean}
   * @private
   */
  isPastUndergrad_(row) {
    if (!row || row.length === 0 || row[0].colspan > 1) return false;
    return leadingNumber(cleanText(row[0].text)) > MAX_COURSE;
  }
}

/**
 * @param {string} className
 * @return {?string} The `cc-*` colour class, if any.
 */
function colourClass(className) {
  return className.split(/\s+/).find((name) => name.startsWith('cc-')) ?? null;
}

/**
 * @param {string} code e.g. '197W'.
 * @return {string} e.g. 'CSE 197W'.
 */
function toCseCode(code) {
  return `CSE ${code.replace(/^CSE\s*/i, '').trim()}`;
}

/**
 * Parses one Autumn/Winter/Spring cell.
 * Returns null if the course isn't offered that quarter. Otherwise returns one of:
 *   {status: 'offered', instructors: string[], sections: number, writing?: true}
 *   {status: 'maybe'}                     ('x?': may be offered)
 *   {status: 'joint', department: 'ECE'}  (taught by another department)
 *   {status: 'merged', mergedWith: 'CSE 197W'}
 * @param {string} text Cleaned cell text.
 * @return {?Object}
 */
export function parseQuarterCell(text) {
  if (!text) return null;
  if (/^x\?$/i.test(text)) return {status: 'maybe'};
  const merged = /^\[merged(?:\s+with)?\s+([^\]]+)\]$/i.exec(text);
  if (merged) return {status: 'merged', mergedWith: toCseCode(merged[1])};
  if (/^[A-Z]{2,6}$/.test(text) && !/^(TBD|X)$/.test(text)) {
    return {status: 'joint', department: text};
  }
  let writing = false;
  const parts = text.split(/\s*[/&]\s*/).map((part) => {
    if (/\(W\)$/i.test(part)) {
      writing = true;
      return part.replace(/\s*\(W\)$/i, '').trim();
    }
    return part.trim();
  }).filter(Boolean);
  const instructors = [...new Set(parts.filter((p) => !/^(tbd|x)$/i.test(p)))];
  const cell = {status: 'offered', instructors, sections: Math.max(parts.length, 1)};
  if (writing) cell.writing = true;
  return cell;
}

/**
 * Turns collected rows into undergrad CSE offerings.
 * @param {!Array<!Array<{className: string, colspan: number, text: string}>>} rows
 * @return {{year: string, legend: !Object<string, string>, courses: !Array<!Object>}}
 */
export function rowsToOfferings(rows) {
  const header = rows.find((row) => row.some((c) => cleanText(c.text) === 'Autumn'));
  if (!header) throw new Error('Header row with quarter names not found.');
  /** @type {!Object<string, number>} */
  const column = {};
  header.forEach((cell, i) => {
    column[cleanText(cell.text)] = i;
  });
  for (const name of [...QUARTERS, 'Title']) {
    if (column[name] === undefined) throw new Error(`Column "${name}" not found.`);
  }
  const year = cleanText(header[0].text);
  const keyColumn = column.Title + 1;

  // The KEY column maps colour classes to labels, e.g. cc-yellow-light -> Required.
  /** @type {!Object<string, string>} */
  const legend = {};
  for (const row of rows) {
    const cell = row[keyColumn];
    const colour = cell && colourClass(cell.className);
    const label = cell && cleanText(cell.text);
    if (colour && label && !legend[colour]) legend[colour] = label;
  }

  const courses = [];
  for (const row of rows) {
    if (row === header || row.length === 0 || row[0].colspan > 1) continue;
    const codeText = cleanText(row[0].text);
    const match = /^(\d{3})([A-Z0-9]*)$/.exec(codeText);
    if (!match) continue; // Other departments (EE205), grad prefixes (M 501, P590).
    const number = Number(match[1]);
    if (number < MIN_COURSE || number > MAX_COURSE) continue;

    const colour = colourClass(row[0].className);
    const quarters = {};
    for (const quarter of QUARTERS) {
      const cell = parseQuarterCell(cleanText(row[column[quarter]]?.text ?? ''));
      if (cell) quarters[quarter] = cell;
    }
    courses.push({
      code: toCseCode(codeText),
      title: cleanText(row[column.Title]?.text ?? ''),
      tag: colour && legend[colour] ? legend[colour].toLowerCase() : null,
      quarters,
    });
  }
  return {year, legend, courses};
}

/**
 * Sanity checks so a page redesign can't overwrite good data with garbage.
 * @param {{year: string, courses: !Array<!Object>}} offerings
 * @param {string=} expectedYear
 * @return {!Array<string>} Problems found; empty when valid.
 */
export function validateOfferings(offerings, expectedYear) {
  const problems = [];
  const {courses} = offerings;
  if (expectedYear && offerings.year !== expectedYear) {
    problems.push(`page year "${offerings.year}" != expected "${expectedYear}"`);
  }
  if (courses.length < 60) problems.push(`only ${courses.length} courses (< 60)`);
  for (const code of ['CSE 311', 'CSE 332', 'CSE 351']) {
    if (!courses.some((course) => course.code === code)) problems.push(`missing ${code}`);
  }
  for (const quarter of QUARTERS) {
    const offered = courses.filter((c) => {
      const status = c.quarters[quarter]?.status;
      return status === 'offered' || status === 'joint';
    }).length;
    if (offered < 20) problems.push(`only ${offered} courses offered in ${quarter} (< 20)`);
  }
  return problems;
}

/**
 * UW academic years start in Autumn, so treat July onward as the next year.
 * @param {!Date} date
 * @return {string} e.g. '2026-2027'.
 */
export function academicYear(date) {
  const start = date.getUTCMonth() >= 6 ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  return `${start}-${start + 1}`;
}

/**
 * @param {string} year e.g. '2026-2027'.
 * @param {number} delta
 * @return {string} e.g. '2027-2028' for delta 1.
 */
export function shiftYear(year, delta) {
  const start = Number(year.slice(0, 4)) + delta;
  return `${start}-${start + 1}`;
}

/**
 * @param {string} year
 * @return {string} Teaching-schedule URL for that academic year.
 */
export function teachingUrl(year) {
  return `${SCHEDULE_BASE}/teaching${year}.html`;
}

/**
 * @param {string} text
 * @return {!Promise<string>} Lowercase hex SHA-256.
 */
export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
