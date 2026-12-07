const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { pool } = require('../db');
const { requireAuth, requireBearerAuth } = require('../session');
const {
  extractGistId,
  fetchGist,
  extractJsonFile,
  validateWrappedBlob,
  kindCodeFor,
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

// Skill-facing publish endpoint — bearer-token authenticated (device flow), keyed on
// (kind, login, year) rather than the dashboard flow's (user_id, gist_id)/slug.
router.post('/wraps', requireBearerAuth, async (req, res) => {
  const { gistId, login, year } = req.body || {};
  if (!gistId || !login || !year) {
    return res.status(400).json({ error: { code: 'invalid_request', message: 'Missing "gistId", "login", or "year"' } });
  }

  let gistData;
  try {
    gistData = await fetchGist(gistId);
  } catch (err) {
    return res.status(404).json({ error: { code: 'gist_not_found', message: err.message } });
  }

  let blob;
  let kind;
  try {
    blob = extractJsonFile(gistData);
    kind = validateWrappedBlob(blob);
  } catch (err) {
    return res.status(422).json({ error: { code: 'invalid_schema', message: err.message } });
  }

  if (blob.login !== login || String(blob.year) !== String(year)) {
    return res.status(422).json({
      error: {
        code: 'invalid_schema',
        message: `Gist content (login=${blob.login}, year=${blob.year}) does not match the requested login/year.`,
      },
    });
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    const [[existing]] = await connection.query(
      'SELECT id, theme FROM wrap_profiles WHERE kind = ? AND login = ? AND year = ?',
      [kind, login, year]
    );

    let profileId;
    let theme;
    const updated = Boolean(existing);
    if (existing) {
      profileId = existing.id;
      theme = existing.theme;
      await connection.query(
        'UPDATE wrap_profiles SET user_id = ?, gist_id = ?, updated_at = NOW() WHERE id = ?',
        [req.user.userId, gistId, profileId]
      );
      await connection.query('UPDATE github_wrap_data SET data = ? WHERE wrap_profile_id = ?', [
        JSON.stringify(blob),
        profileId,
      ]);
    } else {
      const themes = themesForKind(kind);
      theme = themes[crypto.randomInt(themes.length)].replace(/\.html$/, '');
      const [insertResult] = await connection.query(
        `INSERT INTO wrap_profiles (user_id, kind, login, year, gist_id, theme)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [req.user.userId, kind, login, year, gistId, theme]
      );
      profileId = insertResult.insertId;
      await connection.query('INSERT INTO github_wrap_data (wrap_profile_id, data) VALUES (?, ?)', [
        profileId,
        JSON.stringify(blob),
      ]);
    }

    await connection.commit();

    const kindCode = kindCodeFor(kind);
    const baseUrl = process.env.PUBLIC_BASE_URL || '';
    res.json({
      url: `${baseUrl}/${login}/${kindCode}/${year}`,
      importedAt: new Date().toISOString(),
      updated,
    });
  } catch (err) {
    await connection.rollback();
    console.error('Publish via /api/wraps failed:', err);
    res.status(500).json({ error: { code: 'internal_error', message: 'Failed to publish wrap' } });
  } finally {
    connection.release();
  }
});

// Public, unauthenticated feed powering the homepage ticker — never exposes payload data.
router.get('/wraps/recent', async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
  const [rows] = await pool.query(
    'SELECT kind, login, year, updated_at FROM wrap_profiles ORDER BY updated_at DESC LIMIT ?',
    [limit]
  );
  const baseUrl = process.env.PUBLIC_BASE_URL || '';
  res.json({
    wraps: rows.map((r) => ({
      login: r.login,
      year: r.year,
      url: `${baseUrl}/${r.login}/${kindCodeFor(r.kind)}/${r.year}`,
      importedAt: r.updated_at,
    })),
  });
});

module.exports = router;
