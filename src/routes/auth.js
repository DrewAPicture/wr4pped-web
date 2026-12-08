const crypto = require('crypto');
const express = require('express');
const { pool } = require('../db');
const { issueSessionCookie, clearSessionCookie } = require('../session');
const {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchGithubUser,
} = require('../github');

const router = express.Router();
const STATE_COOKIE = 'wr4pped_oauth_state';
const NEXT_COOKIE = 'wr4pped_oauth_next';
const DEFAULT_NEXT = '/dashboard';
// Post-login destinations are matched exactly against this list (never used as a pattern or
// prefix), so ?next= can't be turned into an open redirect.
const ALLOWED_NEXT = new Set(['/dashboard', '/device']);

function safeNext(value) {
  return typeof value === 'string' && ALLOWED_NEXT.has(value) ? value : DEFAULT_NEXT;
}

const OAUTH_COOKIE_OPTS = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  maxAge: 10 * 60 * 1000,
};

router.get('/github', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(STATE_COOKIE, state, OAUTH_COOKIE_OPTS);
  res.cookie(NEXT_COOKIE, safeNext(req.query.next), OAUTH_COOKIE_OPTS);
  res.redirect(buildAuthorizeUrl(state));
});

router.get('/github/callback', async (req, res) => {
  const { code, state } = req.query;
  const expectedState = req.cookies[STATE_COOKIE];
  const next = safeNext(req.cookies[NEXT_COOKIE]);
  res.clearCookie(STATE_COOKIE);
  res.clearCookie(NEXT_COOKIE);

  if (!code || !state || !expectedState || state !== expectedState) {
    return res.status(400).send('OAuth state mismatch. Please try logging in again.');
  }

  try {
    const accessToken = await exchangeCodeForToken(code);
    const ghUser = await fetchGithubUser(accessToken);

    await pool.query(
      `INSERT INTO users (github_id, login, avatar_url)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE login = ?, avatar_url = ?`,
      [String(ghUser.id), ghUser.login, ghUser.avatar_url, ghUser.login, ghUser.avatar_url]
    );

    const [[user]] = await pool.query('SELECT id, login FROM users WHERE github_id = ?', [String(ghUser.id)]);
    issueSessionCookie(res, user);
    res.redirect(next);
  } catch (err) {
    console.error('GitHub OAuth callback failed:', err);
    res.status(500).send('Login failed. Please try again.');
  }
});

router.get('/logout', (req, res) => {
  clearSessionCookie(res);
  res.redirect('/');
});

module.exports = router;
