const express = require('express');
const { pool } = require('../db');
const asyncHandler = require('../async-handler');
const { renderWrapPage } = require('../render-page');

const router = express.Router();

// GitHub's kind code in the /<login>/<kindCode>/<year> route scheme — see
// src/github.js's kindCodeFor for the authoritative kind -> code mapping.
const GITHUB_KIND_CODE = 'gh';

router.get(
  '/:login/:kindCode/:year',
  asyncHandler(async (req, res, next) => {
    const { login, kindCode, year } = req.params;
    if (kindCode !== GITHUB_KIND_CODE) return next(); // not a kind we recognize; let it 404 upstream

    const [[profile]] = await pool.query(
      `SELECT wp.theme, d.data
       FROM wrap_profiles wp
       JOIN github_wrap_data d ON d.wrap_profile_id = wp.id
       WHERE wp.kind = 'github' AND wp.login = ? AND wp.year = ?`,
      [login, year]
    );
    if (!profile) return res.status(404).send('Not found');
    renderWrapPage(res, { kind: 'github', theme: profile.theme, data: profile.data });
  })
);

module.exports = router;
