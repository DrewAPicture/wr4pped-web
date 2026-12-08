// wr4pped:normalize:start
// Turns a schemaVersion 2 data blob (numbers, timestamps and enum IDs only)
// into the field shape the theme templates render. Every label below is
// hardcoded here, so nothing the blob carries is ever written into the page as
// text. v1 blobs pass through unchanged.
// Canonical copy: wr4pped-web scripts/wr4pped-normalize.js. Run
// `node scripts/sync-normalize.js` to copy it into every template, and keep the
// wr4pped skill's templates identical.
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
  var year = raw.year;
  var tz = raw.timeZone || 'UTC';

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // Calendar days are indexes into the year (0 = Jan 1), so no time zone applies.
  function dayDate(i) {
    if (i === null || i === undefined) return null;
    var d = new Date(Date.UTC(year, 0, 1 + i));
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  function weekday(i) { return new Date(Date.UTC(year, 0, 1 + i)).getUTCDay(); }
  // Unix seconds -> ISO 8601 in the blob's time zone, with its offset.
  function localIso(ts) {
    if (ts === null || ts === undefined) return null;
    var parts = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
      timeZoneName: 'longOffset'
    }).formatToParts(new Date(ts * 1000)).forEach(function (p) { parts[p.type] = p.value; });
    var off = (parts.timeZoneName || 'GMT').replace('GMT', '') || 'Z';
    return parts.year + '-' + parts.month + '-' + parts.day + 'T' +
      parts.hour + ':' + parts.minute + ':' + parts.second + off;
  }
  function span(s) {
    if (!s) return { days: 0, startDate: null, endDate: null };
    return { days: s.days, startDate: dayDate(s.start), endDate: s.days ? dayDate(s.start + s.days - 1) : dayDate(s.start) };
  }

  var out = {};
  Object.keys(raw).forEach(function (k) { out[k] = raw[k]; });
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
    month: { name: b.month ? year + '-' + pad(b.month.month) : null, count: b.month ? b.month.count : 0 }
  };
  out.firstCommit = { date: localIso(raw.firstCommitAt) };
  out.lastCommit = { date: localIso(raw.lastCommitAt) };
  var bg = raw.badges || {};
  var wlb = bg.workLifeBalance || {};
  var sch = bg.schedule || {};
  var pg = bg.polyglot || {};
  out.badges = {
    workLifeBalance: { id: WLB[wlb.id] || '', weekendRatio: wlb.weekendRatio || 0 },
    schedule: { id: (SCHEDULE[sch.id] || ['', ''])[0], bucket: (SCHEDULE[sch.id] || ['', ''])[1], share: sch.share || 0 },
    polyglot: { id: POLYGLOT[pg.id] || '', languageCount: pg.languageCount || 0 }
  };
  var top = null;
  (raw.languagesByLines || []).forEach(function (l) {
    if (!top || l.linesAdded + l.linesRemoved > top.linesAdded + top.linesRemoved) top = l;
  });
  out.topLanguageByLines = top ? { name: top.name, linesAdded: top.linesAdded, linesRemoved: top.linesRemoved } : null;
  var notes = NOTES.slice();
  var genDate = out.generatedAt ? out.generatedAt.slice(0, 10) : null;
  if (genDate && genDate < year + '-12-31') {
    notes.push("Streaks, gaps and the year's busiest-week figures are computed through " + genDate +
      ' (the generation date); the year was still in progress.');
  }
  out.methodologyNotes = notes;
  return out;
}
// wr4pped:normalize:end
