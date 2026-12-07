const fs = require('fs');
const path = require('path');
const express = require('express');
const { pool } = require('../db');

const router = express.Router();
const TEMPLATES_DIR = path.join(__dirname, '..', '..', 'templates');

router.get('/:slug', async (req, res) => {
  const [[page]] = await pool.query('SELECT kind, theme, data FROM wrapped_pages WHERE slug = ?', [
    req.params.slug,
  ]);
  if (!page) return res.status(404).send('Not found');

  const templatePath = path.join(TEMPLATES_DIR, page.kind, `${page.theme}.html`);
  let html;
  try {
    html = fs.readFileSync(templatePath, 'utf8');
  } catch {
    return res.status(500).send('Template missing for this page');
  }

  const dataJson = JSON.stringify(page.data);
  html = html.replace('__DATA__', dataJson);

  res.set('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
});

module.exports = router;
