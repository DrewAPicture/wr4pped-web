const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { pool } = require('../db');
const { requireAuth } = require('../session');
const {
  extractGistId,
  fetchGist,
  extractJsonFile,
  validateWrappedBlob,
} = require('../github');

const router = express.Router();
const TEMPLATES_DIR = path.join(__dirname, '..', '..', 'templates');

function themesForKind(kind) {
  const dir = path.join(TEMPLATES_DIR, kind);
  return fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
}

function slugify(login, gistId) {
  const base = `${login}-${gistId.slice(0, 8)}`.toLowerCase().replace(/[^a-z0-9-]/g, '-');
  return base;
}

router.post('/publish', requireAuth, async (req, res) => {
  const { gist } = req.body || {};
  if (!gist || typeof gist !== 'string') {
    return res.status(400).json({ error: 'Missing "gist" field (a gist URL or ID)' });
  }

  try {
    const gistId = extractGistId(gist);
    const gistData = await fetchGist(gistId);
    const blob = extractJsonFile(gistData);
    const kind = validateWrappedBlob(blob);

    const [[existing]] = await pool.query(
      'SELECT id, slug, theme FROM wrapped_pages WHERE user_id = ? AND gist_id = ?',
      [req.user.userId, gistId]
    );

    let theme;
    let slug;
    if (existing) {
      theme = existing.theme;
      slug = existing.slug;
      await pool.query('UPDATE wrapped_pages SET data = ?, updated_at = NOW() WHERE id = ?', [
        JSON.stringify(blob),
        existing.id,
      ]);
    } else {
      const themes = themesForKind(kind);
      theme = themes[crypto.randomInt(themes.length)].replace(/\.html$/, '');
      slug = slugify(req.user.login, gistId);
      await pool.query(
        `INSERT INTO wrapped_pages (user_id, gist_id, slug, kind, theme, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [req.user.userId, gistId, slug, kind, theme, JSON.stringify(blob)]
      );
    }

    res.json({ slug, url: `/w/${slug}`, theme, kind });
  } catch (err) {
    console.error('Publish failed:', err);
    res.status(400).json({ error: err.message || 'Failed to publish gist' });
  }
});

router.get('/pages', requireAuth, async (req, res) => {
  const [rows] = await pool.query(
    'SELECT id, slug, kind, theme, created_at, updated_at FROM wrapped_pages WHERE user_id = ? ORDER BY updated_at DESC',
    [req.user.userId]
  );
  res.json(rows);
});

router.delete('/pages/:id', requireAuth, async (req, res) => {
  const [result] = await pool.query('DELETE FROM wrapped_pages WHERE id = ? AND user_id = ?', [
    req.params.id,
    req.user.userId,
  ]);
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
});

module.exports = router;
