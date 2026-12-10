// wr4pped:normalize:start
// Turns a data blob (numbers, timestamps and enum IDs only) into the field
// shape the theme templates render. Badge labels, day names and methodology
// notes are hardcoded here. The only blob strings that reach the page are the
// login and language names, which the server checks against strict formats
// before rendering.
// Canonical copy: wr4pped-web scripts/wr4pped-normalize.js. Run
// `node scripts/sync-normalize.js` to copy it into every template, and keep the
// wr4pped skill's templates identical.
// The IANA zone a blob's times are shown in, or UTC when the blob has none or
// this browser doesn't know it.
function wr4ppedZone(name) {
  if (!name) return 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return name; } catch (e) { return 'UTC'; }
}
// "Jan 5, 2026 11:12 AM" for an ISO timestamp, in the blob's time zone, so
// every viewer sees the author's local time.
function wr4ppedFormatDateTime(iso, zone) {
  if (!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  var tz = wr4ppedZone(zone);
  return d.toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric', year: 'numeric' }) + ' ' +
    d.toLocaleTimeString('en-US', { timeZone: tz, hour: 'numeric', minute: '2-digit' });
}
function wr4ppedNormalize(raw) {
  if (!raw) return raw;
  var WLB = {
    'wlb-warrior': 'WLB WARRIOR',
    'weekend-opsec': 'WEEKEND OPSEC',
    'side-quest-grinder': 'SIDE QUEST GRINDER',
    'glutton-for-punishment': 'GLUTTON FOR PUNISHMENT'
  };
  var SCHEDULE = {
    'night-owl': ['NIGHT OWL', 'NIGHT'],
    'early-bird': ['EARLY BIRD', 'MORNING'],
    'day-bee': ['DAY BEE', 'DAY']
  };
  var ACCOUNT_AGE = { newborn: ['NEWBORN', '0–1 yrs'], toddler: ['TODDLER', '2–5 yrs'], child: ['CHILD', '6–9 yrs'], adolescent: ['ADOLESCENT', '10–13 yrs'], teenager: ['TEENAGER', '14–17 yrs'], adult: ['ADULT', '18+ yrs'] };
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var NOTES = [
    "Reviews given is approximate — counts PRs reviewed, not individual review submissions (GitHub's search API has no direct review-event count).",
    'Lines added/removed cover default-branch commits only; merge commits often report 0 additions/deletions by Git convention.',
    "Schedule badge (Night Owl / Early Bird / Day Bee) is based on each commit's own local timezone offset, not UTC or the generating machine's local time.",
    'Cleanup commits are default-branch commits that removed more lines than they added.',
    'Repo storage is the current size of the repos you own, not a this-year figure.',
    'Repos per active week counts the distinct repos you committed to (default branches only) in each week with at least one commit; issues closed counts issues you opened that were closed this year, by anyone.'
  ];
  // Own-property lookup, so an ID like "constructor" can't match a built-in.
  function pick(map, id) { return Object.prototype.hasOwnProperty.call(map, id) ? map[id] : undefined; }
  var year = raw.year;
  var tz = wr4ppedZone(raw.timeZone);

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // Calendar days are indexes into the year (0 = Jan 1), so no time zone applies.
  // A missing or non-numeric index gives null, never "NaN-NaN-NaN".
  function dayDate(i) {
    if (typeof i !== 'number' || !isFinite(i)) return null;
    var d = new Date(Date.UTC(year, 0, 1 + i));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function weekday(i) { return new Date(Date.UTC(year, 0, 1 + i)).getUTCDay(); }
  // Unix seconds -> ISO 8601 in the blob's time zone, with its offset. The
  // offset is worked out from the local wall-clock parts rather than with
  // timeZoneName: 'longOffset', which older browsers don't support.
  function localIso(ts) {
    if (typeof ts !== 'number' || !isFinite(ts) || isNaN(new Date(ts * 1000).getTime())) return null;
    var parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).formatToParts(new Date(ts * 1000)).forEach(function (p) { parts[p.type] = p.value; });
    var hour = parts.hour === '24' ? '00' : parts.hour;
    var wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +hour, +parts.minute, +parts.second);
    var mins = Math.round((wall - Math.floor(ts) * 1000) / 60000);
    var off = mins === 0 ? 'Z' : (mins < 0 ? '-' : '+') + pad(Math.floor(Math.abs(mins) / 60)) + ':' + pad(Math.abs(mins) % 60);
    return parts.year + '-' + parts.month + '-' + parts.day + 'T' + hour + ':' + parts.minute + ':' + parts.second + off;
  }
  function span(s) {
    if (!s) return { days: 0, startDate: null, endDate: null };
    var days = typeof s.days === 'number' ? s.days : 0;
    return { days: days, startDate: dayDate(s.start), endDate: days ? dayDate(s.start + days - 1) : dayDate(s.start) };
  }

  var out = {};
  Object.keys(raw).forEach(function (k) { if (k !== '__proto__') out[k] = raw[k]; });
  out.timeZone = tz;
  out.generatedAt = localIso(raw.generatedAt);
  out.calendar = (raw.calendar || []).map(function (c, i) { return { date: dayDate(i), count: c, weekday: weekday(i) }; });
  var wd = raw.weekdayCounts || [0, 0, 0, 0, 0, 0, 0];
  var wdTotal = wd.reduce(function (a, b) { return a + b; }, 0);
  out.weekdayDistribution = DAYS.map(function (name, i) {
    return { name: name, count: wd[i], share: wdTotal ? Math.round((wd[i] / wdTotal) * 10000) / 10000 : 0 };
  });
  var st = raw.streaks || {};
  out.streaks = { longest: span(st.longest), longestGap: span(st.longestGap), streakAtYearEnd: st.streakAtYearEnd || 0 };
  var b = raw.busiest || {};
  out.busiest = {
    day: { date: b.day ? dayDate(b.day.day) : null, count: b.day ? b.day.count : 0 },
    week: { startDate: b.week ? dayDate(b.week.start) : null, count: b.week ? b.week.count : 0 },
    month: { name: b.month && typeof b.month.month === 'number' ? year + '-' + pad(b.month.month) : null, count: b.month ? b.month.count : 0 }
  };
  out.firstCommit = { date: localIso(raw.firstCommitAt) };
  out.lastCommit = { date: localIso(raw.lastCommitAt) };
  var bg = raw.badges || {};
  var wlb = bg.workLifeBalance || {};
  var sch = bg.schedule || {};
  var age = pick(ACCOUNT_AGE, (bg.accountAge || {}).id) || ['', ''];
  out.badges = {
    workLifeBalance: { id: pick(WLB, wlb.id) || '', weekendRatio: wlb.weekendRatio || 0 },
    schedule: { id: (pick(SCHEDULE, sch.id) || ['', ''])[0], bucket: (pick(SCHEDULE, sch.id) || ['', ''])[1], share: sch.share || 0 },
    accountAge: { id: age[0], range: age[1] }
  };
  var top = null;
  (raw.languagesByLines || []).forEach(function (l) {
    if (!top || l.linesAdded + l.linesRemoved > top.linesAdded + top.linesRemoved) top = l;
  });
  out.topLanguageByLines = top ? { name: top.name, linesAdded: top.linesAdded, linesRemoved: top.linesRemoved } : null;
  // GitHub reports disk usage in kilobytes; show it in the largest unit that keeps it >= 1.
  var kb = raw.totals && typeof raw.totals.repoStorageKb === 'number' ? raw.totals.repoStorageKb : 0;
  out.repoStorage = kb >= 1048576 ? (Math.round(kb / 104857.6) / 10) + ' GB'
    : kb >= 1024 ? (Math.round(kb / 102.4) / 10) + ' MB' : Math.round(kb) + ' KB';
  var notes = NOTES.slice();
  var genDate = out.generatedAt ? out.generatedAt.slice(0, 10) : null;
  if (genDate && genDate <= year + '-12-31') {
    notes.push("Streaks, gaps and the year's busiest-week figures are computed through " + genDate +
      ' (the generation date); the year was still in progress.');
  }
  out.methodologyNotes = notes;
  return out;
}
// wr4pped:normalize:end
