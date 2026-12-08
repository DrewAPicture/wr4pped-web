// wr4pped:normalize:start
// Turns a schemaVersion 2 data blob (numbers, timestamps and enum IDs only)
// into the field shape the theme templates render. Badge labels, day names and
// methodology notes are hardcoded here. The only blob strings that reach the
// page are the login and language names, which the server checks against
// strict formats before rendering. v1 blobs pass through unchanged.
// Canonical copy: wr4pped-web scripts/wr4pped-normalize.js. Run
// `node scripts/sync-normalize.js` to copy it into every template, and keep the
// wr4pped skill's templates identical.
// The IANA zone a blob's times are shown in, or UTC when the blob has none or
// this browser doesn't know it.
function wr4ppedZone(name) {
  if (!name) return 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return name; } catch (e) { return 'UTC'; }
}
// "Jan 5, 2026 11:12 AM" for an ISO timestamp, in `zone` (the blob's time
// zone) when given, else in the viewer's own zone, as v1 pages always were.
function wr4ppedFormatDateTime(iso, zone) {
  if (!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return '—';
  var opts = zone ? { timeZone: wr4ppedZone(zone) } : {};
  function o(extra) { var r = {}; for (var k in opts) r[k] = opts[k]; for (var j in extra) r[j] = extra[j]; return r; }
  return d.toLocaleDateString('en-US', o({ month: 'short', day: 'numeric', year: 'numeric' })) + ' ' +
    d.toLocaleTimeString('en-US', o({ hour: 'numeric', minute: '2-digit' }));
}
function wr4ppedNormalize(raw) {
  if (!raw || raw.schemaVersion !== 2) return raw;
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
  var POLYGLOT = { specialist: 'SPECIALIST', generalist: 'GENERALIST', polyglot: 'POLYGLOT' };
  var DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  var NOTES = [
    "Reviews given is approximate — counts PRs reviewed, not individual review submissions (GitHub's search API has no direct review-event count).",
    'Lines added/removed cover default-branch commits only; merge commits often report 0 additions/deletions by Git convention.',
    "Schedule badge (Night Owl / Early Bird / Day Bee) is based on each commit's own local timezone offset, not UTC or the generating machine's local time.",
    'Co-authored commits only count commits whose message carries a Co-authored-by trailer — this undercounts real pairing/collaboration that never got that trailer added.',
    'AI co-authorship (Individual/Claude/Cursor/Codex) is matched by name/email pattern on co-author trailers and may miss a tool if its trailer format changes; Individual means no AI-tool trailer was found, not that no one else co-authored the commit.'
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
    if (typeof ts !== 'number' || !isFinite(ts)) return null;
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
  Object.keys(raw).forEach(function (k) { out[k] = raw[k]; });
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
  var pg = bg.polyglot || {};
  out.badges = {
    workLifeBalance: { id: pick(WLB, wlb.id) || '', weekendRatio: wlb.weekendRatio || 0 },
    schedule: { id: (pick(SCHEDULE, sch.id) || ['', ''])[0], bucket: (pick(SCHEDULE, sch.id) || ['', ''])[1], share: sch.share || 0 },
    polyglot: { id: pick(POLYGLOT, pg.id) || '', languageCount: pg.languageCount || 0 }
  };
  var top = null;
  (raw.languagesByLines || []).forEach(function (l) {
    if (!top || l.linesAdded + l.linesRemoved > top.linesAdded + top.linesRemoved) top = l;
  });
  out.topLanguageByLines = top ? { name: top.name, linesAdded: top.linesAdded, linesRemoved: top.linesRemoved } : null;
  var notes = NOTES.slice();
  if (raw.approximateCommits === true) {
    notes.push('Commit totals, average commit size and lines per active day are approximate: per-repo commit history was only partly available, so the commit count comes from GitHub search totals.');
  }
  var genDate = out.generatedAt ? out.generatedAt.slice(0, 10) : null;
  if (genDate && genDate <= year + '-12-31') {
    notes.push("Streaks, gaps and the year's busiest-week figures are computed through " + genDate +
      ' (the generation date); the year was still in progress.');
  }
  out.methodologyNotes = notes;
  return out;
}
// wr4pped:normalize:end
