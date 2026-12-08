const express = require('express');
const { pool } = require('../db');
const asyncHandler = require('../async-handler');
const { renderWrapPage } = require('../render-page');
const { KIND_CODES, GITHUB_LOGIN_RE } = require('../github');

const router = express.Router();

// GitHub's kind code in the /<login>/<kindCode>/<year> route scheme, from the same mapping
// that builds the URLs POST /api/wraps returns.
const GITHUB_KIND_CODE = KIND_CODES.github;

router.get(
  '/:login/:kindCode/:year',
  asyncHandler(async (req, res, next) => {
    const { login, kindCode, year } = req.params;
    if (kindCode.toLowerCase() !== GITHUB_KIND_CODE) return next(); // not a kind we recognize; let it 404 upstream
    // MySQL would loosely cast '2025abc' or '02025' to 2025; only the canonical form matches.
    if (!/^\d{4}$/.test(year)) return next();
    if (!GITHUB_LOGIN_RE.test(login)) return next();

    // wrap_profiles.login has a case-insensitive collation, so /octocat/ finds "OctoCat".
    // A stale row for the same login can only linger if a rename happened without a new
    // publish; prefer the most recently published one.
    const [[profile]] = await pool.query(
      `SELECT wp.theme, d.data
       FROM wrap_profiles wp
       JOIN github_wrap_data d ON d.wrap_profile_id = wp.id
       WHERE wp.kind = 'github' AND wp.login = ? AND wp.year = ?
       ORDER BY wp.updated_at DESC
       LIMIT 1`,
      [login, Number(year)]
    );
    if (!profile) return res.status(404).send('Not found');
    renderWrapPage(res, { kind: 'github', theme: profile.theme, data: profile.data });
  })
);

module.exports = router;
