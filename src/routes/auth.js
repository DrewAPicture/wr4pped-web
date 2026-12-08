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

router.get('/github', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(STATE_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000,
  });
  res.redirect(buildAuthorizeUrl(state));
});

router.get('/github/callback', async (req, res) => {
  const { code, state } = req.query;
  const expectedState = req.cookies[STATE_COOKIE];
  res.clearCookie(STATE_COOKIE);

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
    res.redirect('/dashboard');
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
