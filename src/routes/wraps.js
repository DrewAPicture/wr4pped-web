const fs = require('fs');
const path = require('path');
const express = require('express');
const { pool } = require('../db');

const router = express.Router();
const TEMPLATES_DIR = path.join(__dirname, '..', '..', 'templates');

// GitHub's kind code in the /<login>/<kindCode>/<year> route scheme — see
// src/github.js's kindCodeFor for the authoritative kind -> code mapping.
const GITHUB_KIND_CODE = 'gh';

router.get('/:login/:kindCode/:year', async (req, res, next) => {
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

  const templatePath = path.join(TEMPLATES_DIR, 'github', `${profile.theme}.html`);
  let html;
  try {
    html = fs.readFileSync(templatePath, 'utf8');
  } catch {
    return res.status(500).send('Template missing for this page');
  }

  html = html.replace('__DATA__', JSON.stringify(profile.data));
  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

module.exports = router;
