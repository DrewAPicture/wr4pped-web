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
// Unknown fields are allowed in v1 because the skill's schema grew over time.
//
// schemaVersion 2 blobs carry no free text at all: every value is a number, a
// boolean, a timestamp, an index or an ID from a fixed list. Templates turn
// them into labels with the hardcoded maps in scripts/wr4pped-normalize.js.
// The only strings left are the login, the time zone, enum IDs and language
// names, each checked against a strict format, and unknown v2 fields may not
// contain strings at all.

const MAX_STRING = 1000;
const MAX_ARRAY = 1000;
const MAX_DEPTH = 8;

// GitHub's username rules, including Enterprise Managed User logins
// (handle_shortcode): https://github.com/GrantBirki/github-username-regex-js
const GITHUB_LOGIN = require('github-username-regex-js');
// The looser pattern earlier versions accepted. Some legacy GitHub logins have
// trailing or doubled hyphens that GITHUB_LOGIN rejects, and pages published
// for them are re-validated on every view, so keep accepting them. Neither
// pattern allows markup.
const LEGACY_LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;
// GITHUB_LOGIN's EMU branch has no length limit, so cap logins here: a 39-char
// handle, "_" and a shortcode fit well within it.
const MAX_LOGIN = 64;
const LOGIN = { test: (s) => s.length <= MAX_LOGIN && (LEGACY_LOGIN.test(s) || GITHUB_LOGIN.test(s)) };
// IANA zone names, canonical or alias ("Asia/Kolkata", "Etc/UTC", "US/Pacific").
// The name must also be one Intl.DateTimeFormat accepts; see checkSpec.
const TIME_ZONE = /^[A-Za-z][A-Za-z0-9_+\-\/]{0,63}$/;
// GitHub Linguist language names, e.g. "C++", "C#", "Objective-C", "Ren'Py",
// "Graphviz (DOT)". No "<", ">", '"' or "&".
const LANGUAGE = /^[A-Za-z0-9][A-Za-z0-9 +#.*()'\/,_-]{0,49}$/;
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
  array: (items, opts = {}) => ({ type: 'array', items, ...opts }),
  oneOf: (values) => ({ type: 'enum', values }),
  timeZone: () => ({ type: 'timeZone' }),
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

// schemaVersion 2. Instants are Unix seconds; calendar days are indexes into
// the year (0 = Jan 1); timeZone is the IANA zone the instants are shown in.
// Upper bound is 2100-01-01, the same ceiling as `year`.
const ts = () => t.int({ min: 0, max: 4102444800 });
const dayIndex = () => t.int({ min: 0, max: 365 });
// Templates read every streak and busiest field, so v2 requires them; a year
// with no activity writes zeros (start 0, month 1) rather than null.
const span2 = () =>
  t.object({ days: t.int({ min: 0, max: 366 }), start: dayIndex() }, { strict: true, required: ['days', 'start'] });
// v2 lists may not hold null items: templates read every item.
const list = (items, opts = {}) => t.array(items, { noNullItems: true, ...opts });
const language = () => t.string({ pattern: LANGUAGE, label: 'a GitHub language name' });

const GITHUB_BLOB_V2 = t.object(
  {
    schemaVersion: t.oneOf([2]),
    kind: t.oneOf(['github']),
    login: t.string({ pattern: LOGIN, label: 'a GitHub login' }),
    year: t.int({ min: 2008, max: 2100 }),
    generatedAt: ts(),
    timeZone: t.timeZone(),
    isWorkProfile: t.bool(),
    // true when the commit count fell back to search totals; templates add a note.
    approximateCommits: t.bool(),
    // Same fields as v1, but strict: unknown keys may not hold text.
    totals: { ...GITHUB_BLOB.fields.totals, strict: true },
    averages: { ...GITHUB_BLOB.fields.averages, strict: true },
    aiCoAuthorship: { ...GITHUB_BLOB.fields.aiCoAuthorship, strict: true },
    streaks: t.object(
      { longest: span2(), longestGap: span2(), streakAtYearEnd: t.int({ min: 0 }) },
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
    biggestCommit: { ...GITHUB_BLOB.fields.biggestCommit, strict: true },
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
        polyglot: t.object(
          { id: t.oneOf(['specialist', 'generalist', 'polyglot']), languageCount: t.int({ min: 0 }) },
          { strict: true }
        ),
      },
      { strict: true }
    ),
    calendar: list(t.int({ min: 0 }), { maxLength: 366 }),
    weekdayCounts: list(t.int({ min: 0 }), { minLength: 7, maxLength: 7 }),
    languages: list(
      t.object({ name: language(), weight: t.number() }, { strict: true, required: ['name', 'weight'] })
    ),
    languagesByLines: list(
      t.object(
        { name: language(), linesAdded: t.number(), linesRemoved: t.number(), netLines: t.number() },
        { strict: true, required: ['name', 'linesAdded', 'linesRemoved', 'netLines'] }
      )
    ),
  },
  {
    required: [
      'schemaVersion', 'login', 'year', 'totals', 'timeZone', 'generatedAt',
      'streaks', 'busiest', 'averages', 'aiCoAuthorship', 'biggestCommit',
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
        if (spec.noNullItems && (v === null || v === undefined)) fail(`${path}[${i}]`, 'must not be null');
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

const SCHEMAS = { github: { 1: GITHUB_BLOB, 2: GITHUB_BLOB_V2 } };

// Throws a BlobError describing the first problem found.
function validateBlob(kind, blob) {
  const versions = Object.hasOwn(SCHEMAS, kind) ? SCHEMAS[kind] : null;
  if (!versions) throw new BlobError(`Unsupported wr4pped kind "${String(kind).slice(0, 40)}"`);
  if (!isPlainObject(blob)) throw new BlobError('Gist JSON must be an object');
  // Only an exact 2 selects v2, matching wr4ppedNormalize in the templates.
  // Anything else (missing, null, 1, "1.0", ...) is checked as v1, as it was
  // before v2 existed, so pages already published keep rendering.
  const version = blob.schemaVersion === 2 ? 2 : 1;
  checkGeneric(blob, '', 0);
  checkSpec(blob, versions[version], '');
  if (version === 2) checkV2Consistency(blob);
}

// Cross-field checks a per-field schema can't express.
function checkV2Consistency(blob) {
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
