// Schema for wr4pped:github data blobs, as produced by the wr4pped skill
// (skills/github/references/example.json in DrewAPicture/wr4pped).
//
// Templates build parts of each page from these values with innerHTML, so the
// schema is a security boundary, not just a shape check:
// - known fields must have the right type, and identifiers/dates must match a
//   strict format;
// - every string anywhere in the blob, including fields this schema doesn't
//   know yet, must be free of "<" and ">", so no value can carry markup. The
//   one exception is methodologyNotes: free-text caveats that every template
//   writes with textContent, so they may say things like "PRs > 500 lines".
//   A template that ever renders them with innerHTML must escape them first.
// - strings that templates put inside quoted HTML attributes (weekday names)
//   must also be free of quotes and "&".
// Unknown fields are allowed because the skill's schema grows over time.

const MAX_STRING = 1000;
const MAX_ARRAY = 1000;
const MAX_DEPTH = 8;

// Letters, digits and hyphens, plus "_" for Enterprise Managed User logins
// (handle_shortcode).
const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
// Paths of strings that templates only ever render as text.
const TEXT_ONLY = /^methodologyNotes\[\d+\]$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const MONTH = /^\d{4}-\d{2}$/;
// Strings templates place inside a quoted HTML attribute (weekday names go into
// title="..."), so they also must not contain quotes or "&".
const ATTR_SAFE = /^[^"'&<>]*$/;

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
  array: (items) => ({ type: 'array', items }),
};

// An object whose known keys must be numbers. Unknown keys only get the generic
// rules, like unknown fields anywhere else.
const numbers = (keys) => t.object(Object.fromEntries(keys.map((k) => [k, t.number()])));

const date = () => t.string({ pattern: DATE, label: 'a YYYY-MM-DD date' });
const datetime = () => t.string({ pattern: DATETIME, label: 'an ISO 8601 timestamp' });
const shortText = (max = 100) => t.string({ max });
const span = () => t.object({ days: t.int(), startDate: date(), endDate: date() });
const named = (extra) => t.object({ name: shortText(), ...extra });
const coAuthor = () => t.object({ name: shortText(200), email: shortText(254), commits: t.int() });

const GITHUB_BLOB = t.object(
  {
    kind: t.string({ max: 40 }),
    login: t.string({ pattern: LOGIN, label: 'a GitHub login' }),
    year: t.int({ min: 2008, max: 2100 }),
    generatedAt: datetime(),
    isWorkProfile: t.bool(),
    totals: numbers([
      'contributions', 'commits', 'linesAdded', 'linesRemoved', 'netLines', 'pullRequestsOpened',
      'issuesOpened', 'reviewsGiven', 'activeDays', 'activeWeeks', 'distinctRepos', 'distinctLanguages',
      'followers', 'distinctOrgs', 'newReposCreated', 'comments', 'reposForked', 'mergeCommits',
      'directCommits', 'coAuthoredCommits',
    ]),
    averages: numbers([
      'contributionsPerWeekAll', 'contributionsPerWeekActive', 'avgCommitSize', 'deletionRatio',
      'reviewToPrRatio', 'mergeRatio', 'codeVelocity',
    ]),
    aiCoAuthorship: numbers(['individual', 'claude', 'cursor', 'codex']),
    topCoAuthor: coAuthor(),
    coAuthors: t.array(coAuthor()),
    streaks: t.object({ longest: span(), longestGap: span(), streakAtYearEnd: t.int() }),
    busiest: t.object({
      day: t.object({ date: date(), count: t.int() }),
      week: t.object({ startDate: date(), count: t.int() }),
      month: t.object({ name: t.string({ pattern: MONTH, label: 'a YYYY-MM month' }), count: t.int() }),
    }),
    firstCommit: t.object({ date: datetime() }),
    lastCommit: t.object({ date: datetime() }),
    biggestCommit: numbers(['additions', 'deletions', 'total']),
    badges: t.object({
      workLifeBalance: t.object({ id: shortText(40), weekendRatio: t.number() }),
      schedule: t.object({ id: shortText(40), bucket: shortText(40), share: t.number() }),
      polyglot: t.object({ id: shortText(40), languageCount: t.int() }),
    }),
    calendar: t.array(t.object({ date: date(), count: t.int(), weekday: t.int({ min: 0, max: 6 }) })),
    methodologyNotes: t.array(shortText(MAX_STRING)),
    languages: t.array(named({ weight: t.number() })),
    languagesByLines: t.array(named({ linesAdded: t.number(), linesRemoved: t.number(), netLines: t.number() })),
    topLanguageByLines: named({ linesAdded: t.number(), linesRemoved: t.number() }),
    weekdayDistribution: t.array(
      t.object({
        name: t.string({ max: 100, pattern: ATTR_SAFE, label: 'free of quotes, "&", "<" and ">"' }),
        count: t.int(),
        share: t.number(),
      })
    ),
  },
  { required: ['login', 'year', 'totals'] }
);

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// Rules for every value, known or not.
function checkGeneric(value, path, depth) {
  if (depth > MAX_DEPTH) fail(path, 'is nested too deeply');
  if (typeof value === 'string') {
    if (value.length > MAX_STRING) fail(path, `is longer than ${MAX_STRING} characters`);
    if (/[<>]/.test(value) && !TEXT_ONLY.test(path)) fail(path, 'must not contain "<" or ">"');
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
    case 'array':
      if (!Array.isArray(value)) fail(path, 'must be a list');
      value.forEach((v, i) => checkSpec(v, spec.items, `${path}[${i}]`));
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
}

module.exports = { BlobError, validateBlob };
