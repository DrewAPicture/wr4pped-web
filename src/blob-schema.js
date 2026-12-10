// Schema for wr4pped:github data blobs, as produced by the wr4pped skill
// (skills/github/references/example.json in DrewAPicture/wr4pped).
//
// Templates build parts of each page from these values with innerHTML, so the
// schema is a security boundary, not just a shape check. A blob carries no free
// text: every value is a number, a boolean, a timestamp, a day index or an ID
// from a fixed list, and templates turn them into labels with the hardcoded
// maps in scripts/wr4pped-normalize.js. The only strings are the login, the
// time zone, enum IDs and language names, each checked against a strict
// format. Objects are strict: fields the schema doesn't know may hold numbers
// and booleans but never strings. On top of that, no string or key anywhere
// may contain "<" or ">".

const MAX_STRING = 1000;
const MAX_ARRAY = 1000;
const MAX_DEPTH = 8;

// GitHub's username rules, including Enterprise Managed User logins
// (handle_shortcode): https://github.com/GrantBirki/github-username-regex-js
const GITHUB_LOGIN = require('github-username-regex-js');
// The classic pattern. Some older GitHub accounts have trailing or doubled
// hyphens that GITHUB_LOGIN rejects. Neither pattern allows markup.
const CLASSIC_LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
// GITHUB_LOGIN's EMU branch has no length limit, so cap logins here: a 39-char
// handle, "_" and a shortcode fit well within it.
const MAX_LOGIN = 64;
const LOGIN = { test: (s) => s.length <= MAX_LOGIN && (CLASSIC_LOGIN.test(s) || GITHUB_LOGIN.test(s)) };
// IANA zone names, canonical or alias ("Asia/Kolkata", "Etc/UTC", "US/Pacific").
// The name must also be one Intl.DateTimeFormat accepts; see checkSpec.
const TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+\-\/]{0,63}$/;
// GitHub Linguist language names, e.g. "C++", "C#", "Objective-C", "Ren'Py",
// "Graphviz (DOT)". No "<", ">", '"' or "&".
const LANGUAGE = /^[A-Za-z0-9][A-Za-z0-9 +#.*()'\/,_-]{0,49}$/;
class BlobError extends Error {}

function fail(path, message) {
  throw new BlobError(`Gist JSON field "${path}" ${message}`);
}

const t = {
  string: (opts = {}) => ({ type: 'string', ...opts }),
  number: (opts = {}) => ({ type: 'number', ...opts }),
  int: (opts = {}) => ({ type: 'number', integer: true, ...opts }),
  bool: () => ({ type: 'boolean' }),
  object: (fields, opts = {}) => ({ type: 'object', fields, ...opts }),
  array: (items, opts = {}) => ({ type: 'array', items, ...opts }),
  oneOf: (values) => ({ type: 'enum', values }),
  timeZone: () => ({ type: 'timeZone' }),
};

// A strict object whose known keys must be numbers.
const numbers = (keys) => t.object(Object.fromEntries(keys.map((k) => [k, t.number()])), { strict: true });

// Instants are Unix seconds, up to 2100-01-01 (the same ceiling as `year`);
// calendar days are indexes into the year (0 = Jan 1); timeZone is the IANA
// zone the instants are shown in.
const ts = () => t.int({ min: 0, max: 4102444800 });
const dayIndex = () => t.int({ min: 0, max: 365 });
// Templates read every streak and busiest field, so they are required; a year
// with no activity writes zeros (start 0, month 1) rather than null.
const span = () =>
  t.object({ days: t.int({ min: 0, max: 366 }), start: dayIndex() }, { strict: true, required: ['days', 'start'] });
const language = () => t.string({ pattern: LANGUAGE, label: 'a GitHub language name' });

const GITHUB_BLOB = t.object(
  {
    kind: t.oneOf(['github']),
    login: t.string({ pattern: LOGIN, label: 'a GitHub login' }),
    year: t.int({ min: 2008, max: 2100 }),
    generatedAt: ts(),
    timeZone: t.timeZone(),
    isWorkProfile: t.bool(),
    totals: numbers([
      'contributions', 'commits', 'linesAdded', 'linesRemoved', 'netLines', 'pullRequestsOpened',
      'issuesOpened', 'reviewsGiven', 'activeDays', 'activeWeeks', 'distinctRepos', 'distinctLanguages',
      'followers', 'distinctOrgs', 'newReposCreated', 'comments', 'reposForked', 'mergeCommits',
      'directCommits', 'cleanupCommits', 'pullRequestsMerged', 'issuesClosed', 'peakWeekRepos',
      'driveByRepos', 'gistsPublic', 'gistsSecret', 'repoStorageKb',
    ]),
    averages: numbers([
      'contributionsPerWeekAll', 'contributionsPerWeekActive', 'avgCommitSize', 'deletionRatio',
      'reviewToPrRatio', 'mergeRatio', 'codeVelocity', 'reposPerActiveWeek',
    ]),
    streaks: t.object(
      { longest: span(), longestGap: span(), streakAtYearEnd: t.int({ min: 0 }) },
      { strict: true, required: ['longest', 'longestGap', 'streakAtYearEnd'] }
    ),
    busiest: t.object(
      {
        day: t.object({ day: dayIndex(), count: t.int() }, { strict: true, required: ['day', 'count'] }),
        week: t.object({ start: dayIndex(), count: t.int() }, { strict: true, required: ['start', 'count'] }),
        month: t.object({ month: t.int({ min: 1, max: 12 }), count: t.int() }, { strict: true, required: ['month', 'count'] }),
      },
      { strict: true, required: ['day', 'week', 'month'] }
    ),
    firstCommitAt: ts(),
    lastCommitAt: ts(),
    biggestCommit: numbers(['additions', 'deletions', 'total']),
    badges: t.object(
      {
        workLifeBalance: t.object(
          {
            id: t.oneOf(['wlb-warrior', 'weekend-opsec', 'side-quest-grinder', 'glutton-for-punishment']),
            weekendRatio: t.number(),
          },
          { strict: true }
        ),
        schedule: t.object({ id: t.oneOf(['night-owl', 'early-bird', 'day-bee']), share: t.number() }, { strict: true }),
        accountAge: t.object(
          { id: t.oneOf(['newborn', 'toddler', 'child', 'adolescent', 'teenager', 'adult']) },
          { strict: true }
        ),
      },
      { strict: true }
    ),
    calendar: t.array(t.int({ min: 0 }), { maxLength: 366 }),
    weekdayCounts: t.array(t.int({ min: 0 }), { minLength: 7, maxLength: 7 }),
    languages: t.array(
      t.object({ name: language(), weight: t.number() }, { strict: true, required: ['name', 'weight'] })
    ),
    languagesByLines: t.array(
      t.object(
        { name: language(), linesAdded: t.number(), linesRemoved: t.number(), netLines: t.number() },
        { strict: true, required: ['name', 'linesAdded', 'linesRemoved', 'netLines'] }
      )
    ),
  },
  {
    required: [
      'login', 'year', 'totals', 'timeZone', 'generatedAt',
      'streaks', 'busiest', 'averages', 'biggestCommit',
    ],
    strict: true,
  }
);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Rules for every value, known or not.
function checkGeneric(value, path, depth) {
  if (depth > MAX_DEPTH) fail(path, 'is nested too deeply');
  if (typeof value === 'string') {
    if (value.length > MAX_STRING) fail(path, `is longer than ${MAX_STRING} characters`);
    if (/[<>]/.test(value)) fail(path, 'must not contain "<" or ">"');
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail(path, 'must be a finite number');
  } else if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY) fail(path, `has more than ${MAX_ARRAY} items`);
    value.forEach((v, i) => checkGeneric(v, `${path}[${i}]`, depth + 1));
  } else if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const childPath = path ? `${path}.${k}` : k;
      if (/[<>]/.test(k) || k.length > 100) fail(childPath.slice(0, 80), 'has an invalid key');
      checkGeneric(v, childPath, depth + 1);
    }
  }
}

// Intl.supportedValuesOf('timeZone') lists only ICU's canonical names, which
// leaves out common aliases (Asia/Kolkata, Etc/UTC) and changes between ICU
// versions, so ask Intl.DateTimeFormat whether it knows the name instead.
function isTimeZone(value) {
  if (typeof value !== 'string' || !TIME_ZONE.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

// In strict objects, fields the schema doesn't know may hold numbers and
// booleans (and lists or objects of them) but never strings.
function checkNoStrings(value, path) {
  if (typeof value === 'string') fail(path, 'is not a known field, so it may not be text');
  if (Array.isArray(value)) value.forEach((v, i) => checkNoStrings(v, `${path}[${i}]`));
  else if (isPlainObject(value)) for (const [k, v] of Object.entries(value)) checkNoStrings(v, `${path}.${k}`);
}

// Rules for fields the schema knows. null is accepted for any known field the
// schema doesn't require, so a skill can mark a stat as unavailable.
function checkSpec(value, spec, path) {
  if (value === null || value === undefined) return;
  switch (spec.type) {
    case 'string':
      if (typeof value !== 'string') fail(path, 'must be a string');
      if (spec.max && value.length > spec.max) fail(path, `is longer than ${spec.max} characters`);
      if (spec.pattern && !spec.pattern.test(value)) fail(path, `must be ${spec.label}`);
      break;
    case 'number':
      if (typeof value !== 'number') fail(path, 'must be a number');
      if (spec.integer && !Number.isInteger(value)) fail(path, 'must be a whole number');
      if (spec.min !== undefined && value < spec.min) fail(path, `must be at least ${spec.min}`);
      if (spec.max !== undefined && value > spec.max) fail(path, `must be at most ${spec.max}`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') fail(path, 'must be true or false');
      break;
    case 'enum':
      if (!spec.values.includes(value)) fail(path, `must be one of: ${spec.values.join(', ')}`);
      break;
    case 'timeZone':
      if (!isTimeZone(value)) fail(path, 'must be an IANA time zone like America/Denver');
      break;
    case 'array':
      if (!Array.isArray(value)) fail(path, 'must be a list');
      if (spec.minLength !== undefined && value.length < spec.minLength) fail(path, `must have at least ${spec.minLength} items`);
      if (spec.maxLength !== undefined && value.length > spec.maxLength) fail(path, `must have at most ${spec.maxLength} items`);
      value.forEach((v, i) => {
        // Templates read every item, so lists may not hold null.
        if (v === null || v === undefined) fail(`${path}[${i}]`, 'must not be null');
        checkSpec(v, spec.items, `${path}[${i}]`);
      });
      break;
    case 'object':
      if (!isPlainObject(value)) fail(path, 'must be an object');
      for (const key of spec.required || []) {
        if (value[key] === null || value[key] === undefined) fail(path ? `${path}.${key}` : key, 'is required');
      }
      if (spec.fields) {
        for (const [key, sub] of Object.entries(spec.fields)) {
          checkSpec(value[key], sub, path ? `${path}.${key}` : key);
        }
      }
      if (spec.strict) {
        for (const [key, v] of Object.entries(value)) {
          if (!spec.fields || !Object.hasOwn(spec.fields, key)) checkNoStrings(v, path ? `${path}.${key}` : key);
        }
      }
      break;
    default:
      throw new Error(`Unknown schema type ${spec.type}`);
  }
}

const SCHEMAS = { github: GITHUB_BLOB };

// Throws a BlobError describing the first problem found.
function validateBlob(kind, blob) {
  const schema = Object.hasOwn(SCHEMAS, kind) ? SCHEMAS[kind] : null;
  if (!schema) throw new BlobError(`Unsupported wr4pped kind "${String(kind).slice(0, 40)}"`);
  if (!isPlainObject(blob)) throw new BlobError('Gist JSON must be an object');
  checkGeneric(blob, '', 0);
  checkSpec(blob, schema, '');
  checkConsistency(blob);
}

// Cross-field checks a per-field schema can't express.
function checkConsistency(blob) {
  const leap = (blob.year % 4 === 0 && blob.year % 100 !== 0) || blob.year % 400 === 0;
  const days = leap ? 366 : 365;
  if (Array.isArray(blob.calendar) && blob.calendar.length !== days) {
    fail('calendar', `must have one count per day of ${blob.year} (${days})`);
  }
  for (const [path, idx] of [
    ['streaks.longest.start', blob.streaks?.longest?.start],
    ['streaks.longestGap.start', blob.streaks?.longestGap?.start],
    ['busiest.day.day', blob.busiest?.day?.day],
    ['busiest.week.start', blob.busiest?.week?.start],
  ]) {
    if (typeof idx === 'number' && idx >= days) fail(path, `must be a day of ${blob.year} (0-${days - 1})`);
  }
  for (const name of ['longest', 'longestGap']) {
    const s = blob.streaks?.[name];
    if (typeof s?.start === 'number' && typeof s?.days === 'number' && s.start + s.days > days) {
      fail(`streaks.${name}`, `must end within ${blob.year}`);
    }
  }
}

module.exports = { BlobError, validateBlob };
