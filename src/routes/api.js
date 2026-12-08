const crypto = require('crypto');
const express = require('express');
const { pool } = require('../db');
const { requireAuth, requireBearerAuth } = require('../session');
const {
  extractGistId,
  fetchGist,
  fetchGithubUserByLogin,
  extractJsonFile,
  validateWrappedBlob,
  kindCodeFor,
} = require('../github');
const { assertKnownKind, themesForKind } = require('../templates');
const asyncHandler = require('../async-handler');

const router = express.Router();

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
    assertKnownKind(kind);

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
      theme = themes[crypto.randomInt(themes.length)];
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

router.get('/pages', requireAuth, asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT id, slug, kind, theme, created_at, updated_at FROM wrapped_pages WHERE user_id = ? ORDER BY updated_at DESC',
    [req.user.userId]
  );
  res.json(rows);
}));

router.delete('/pages/:id', requireAuth, asyncHandler(async (req, res) => {
  const [result] = await pool.query('DELETE FROM wrapped_pages WHERE id = ? AND user_id = ?', [
    req.params.id,
    req.user.userId,
  ]);
  if (result.affectedRows === 0) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
}));

function apiError(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

// Skill-facing publish endpoint — bearer-token authenticated (device flow), keyed on
// (kind, login, year) rather than the dashboard flow's (user_id, gist_id)/slug.
router.post('/wraps', requireBearerAuth, async (req, res) => {
  const { gistId: gistInput, login, year } = req.body || {};
  if (typeof gistInput !== 'string' || typeof login !== 'string' || year === undefined || year === null) {
    return apiError(res, 400, 'invalid_request', 'Missing "gistId", "login", or "year"');
  }
  if (!/^\d{4}$/.test(String(year))) {
    return apiError(res, 400, 'invalid_request', '"year" must be a four-digit year');
  }
  let gistId;
  try {
    gistId = extractGistId(gistInput);
  } catch (err) {
    return apiError(res, 400, 'invalid_request', err.message);
  }
  if (gistId.length > 64) {
    return apiError(res, 400, 'invalid_request', '"gistId" is too long');
  }

  let connection;
  try {
    // The token's login is a snapshot from when it was issued; check the current account row
    // so a deleted account or a GitHub rename can't keep publishing under the old name.
    const [[account]] = await pool.query('SELECT id, github_id, login FROM users WHERE id = ?', [req.user.userId]);
    if (!account) {
      return apiError(res, 401, 'unauthorized', 'Account for this access token no longer exists');
    }
    if (account.login.toLowerCase() !== login.toLowerCase()) {
      return apiError(res, 403, 'forbidden', `You can only publish wraps for your own login (${account.login}). If you renamed your GitHub account, log out of wr4pped.dev, log back in and approve a new device code.`);
    }

    let gistData;
    try {
      gistData = await fetchGist(gistId);
    } catch (err) {
      if (err.notFound) return apiError(res, 404, 'gist_not_found', err.message);
      // Rate limits, GitHub outages and network errors: the gist may be fine, so say so.
      return apiError(res, 502, 'github_unavailable', `Couldn't fetch the gist from GitHub right now; try again later. (${err.message})`);
    }

    let blob;
    let kind;
    try {
      blob = extractJsonFile(gistData);
      kind = validateWrappedBlob(blob);
    } catch (err) {
      return apiError(res, 422, 'invalid_schema', err.message);
    }

    // Only kinds with a payload table and a route are publishable this way.
    if (kind !== 'github') {
      return apiError(res, 422, 'invalid_schema', `Kind "${kind}" can't be published via /api/wraps.`);
    }

    if (typeof blob.login !== 'string' || blob.login.toLowerCase() !== login.toLowerCase() || String(blob.year) !== String(year)) {
      return apiError(
        res,
        422,
        'invalid_schema',
        `Gist content (login=${blob.login}, year=${blob.year}) does not match the requested login/year.`
      );
    }

    // Store GitHub's canonical casing; lookups are case-insensitive under MySQL's default collation.
    const canonicalLogin = account.login;
    const yearNum = Number(year);
    const dataJson = JSON.stringify(blob);

    // users.login is only refreshed at browser login, so after a GitHub rename two accounts can
    // both claim a login here. Before one account's publish replaces another's wrap, confirm with
    // GitHub that the login currently belongs to the publisher. Returns an error-response
    // function, or null when the publisher owns the login.
    const verifyLoginOwnership = async () => {
      let ghUser;
      try {
        ghUser = await fetchGithubUserByLogin(canonicalLogin);
      } catch (err) {
        return () =>
          apiError(res, 502, 'github_unavailable', `Couldn't verify the login with GitHub right now; try again later. (${err.message})`);
      }
      if (!ghUser || String(ghUser.id) !== String(account.github_id)) {
        return () =>
          apiError(
            res,
            403,
            'forbidden',
            `GitHub login "${canonicalLogin}" doesn't belong to this account anymore. Log in at wr4pped.dev again, then republish.`
          );
      }
      return null;
    };

    // Do the GitHub check before taking the row lock, so a slow GitHub never holds a pooled
    // connection and a wrap_profiles lock open.
    let ownershipVerified = false;
    const [[preexisting]] = await pool.query(
      'SELECT user_id FROM wrap_profiles WHERE kind = ? AND login = ? AND year = ?',
      [kind, canonicalLogin, yearNum]
    );
    if (preexisting && preexisting.user_id !== account.id) {
      const fail = await verifyLoginOwnership();
      if (fail) return fail();
      ownershipVerified = true;
    }

    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [[existing]] = await connection.query(
      'SELECT id, user_id, theme FROM wrap_profiles WHERE kind = ? AND login = ? AND year = ? FOR UPDATE',
      [kind, canonicalLogin, yearNum]
    );

    // The row changed hands between the pre-check and the lock (rare): don't call GitHub while
    // holding the lock; release it and ask the client to retry, which re-runs the check above.
    if (existing && existing.user_id !== account.id && !ownershipVerified) {
      await connection.rollback();
      return apiError(res, 409, 'conflict', 'This wrap was just changed by another publish; try again.');
    }

    let profileId;
    let theme;
    const updated = Boolean(existing);
    if (existing) {
      profileId = existing.id;
      theme = existing.theme;
      await connection.query(
        'UPDATE wrap_profiles SET user_id = ?, login = ?, gist_id = ?, updated_at = NOW() WHERE id = ?',
        [account.id, canonicalLogin, gistId, profileId]
      );
      await connection.query('UPDATE github_wrap_data SET data = ? WHERE wrap_profile_id = ?', [dataJson, profileId]);
    } else {
      const themes = themesForKind(kind);
      theme = themes[crypto.randomInt(themes.length)].replace(/\.html$/, '');
      const [insertResult] = await connection.query(
        `INSERT INTO wrap_profiles (user_id, kind, login, year, gist_id, theme)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [account.id, kind, canonicalLogin, yearNum, gistId, theme]
      );
      profileId = insertResult.insertId;
      await connection.query('INSERT INTO github_wrap_data (wrap_profile_id, data) VALUES (?, ?)', [
        profileId,
        dataJson,
      ]);
    }

    await connection.commit();

    const baseUrl = process.env.PUBLIC_BASE_URL || '';
    res.json({
      url: `${baseUrl}/${canonicalLogin}/${kindCodeFor(kind)}/${yearNum}`,
      importedAt: new Date().toISOString(),
      updated,
    });
  } catch (err) {
    if (connection) await connection.rollback().catch(() => {});
    console.error('Publish via /api/wraps failed:', err);
    if (!res.headersSent) apiError(res, 500, 'internal_error', 'Failed to publish wrap');
  } finally {
    if (connection) connection.release();
  }
});

// Public, unauthenticated feed powering the homepage ticker — never exposes payload data.
router.get('/wraps/recent', async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const [rows] = await pool.query(
      'SELECT kind, login, year, updated_at FROM wrap_profiles ORDER BY updated_at DESC LIMIT ?',
      [limit]
    );
    const baseUrl = process.env.PUBLIC_BASE_URL || '';
    const wraps = [];
    for (const r of rows) {
      let kindCode;
      try {
        kindCode = kindCodeFor(r.kind);
      } catch {
        continue; // a row of a kind with no route can't be linked to; leave it out
      }
      wraps.push({
        login: r.login,
        year: r.year,
        url: `${baseUrl}/${encodeURIComponent(r.login)}/${kindCode}/${r.year}`,
        importedAt: r.updated_at,
      });
    }
    res.json({ wraps });
  } catch (err) {
    console.error('Listing recent wraps failed:', err);
    apiError(res, 500, 'internal_error', 'Failed to list recent wraps');
  }
});

module.exports = router;
