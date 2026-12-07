const crypto = require('crypto');
const express = require('express');
const { pool } = require('../db');
const { requireAuth, issueSessionToken } = require('../session');

const router = express.Router();

const CODE_TTL_MS = 15 * 60 * 1000;
const POLL_INTERVAL_SECONDS = 5;
const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O/1/I

function generateUserCode() {
  const part = () =>
    Array.from({ length: 4 }, () => USER_CODE_ALPHABET[crypto.randomInt(USER_CODE_ALPHABET.length)]).join('');
  return `${part()}-${part()}`;
}

router.post('/start', async (req, res) => {
  const deviceCode = crypto.randomBytes(32).toString('hex');
  const userCode = generateUserCode();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);

  await pool.query(
    `INSERT INTO device_codes (device_code, user_code, status, expires_at)
     VALUES (?, ?, 'pending', ?)`,
    [deviceCode, userCode, expiresAt]
  );

  res.json({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: `${process.env.PUBLIC_BASE_URL || ''}/device`,
    expires_in: CODE_TTL_MS / 1000,
    interval: POLL_INTERVAL_SECONDS,
  });
});

router.post('/approve', requireAuth, async (req, res) => {
  const { user_code } = req.body || {};
  if (!user_code) {
    return res.status(400).json({ error: { code: 'invalid_request', message: 'Missing "user_code"' } });
  }

  const [result] = await pool.query(
    `UPDATE device_codes SET status = 'approved', user_id = ?
     WHERE user_code = ? AND status = 'pending' AND expires_at > NOW()`,
    [req.user.userId, user_code]
  );
  if (result.affectedRows === 0) {
    return res.status(404).json({ error: { code: 'invalid_user_code', message: 'That code is unknown, expired, or already used.' } });
  }
  res.json({ ok: true });
});

router.post('/deny', requireAuth, async (req, res) => {
  const { user_code } = req.body || {};
  if (!user_code) {
    return res.status(400).json({ error: { code: 'invalid_request', message: 'Missing "user_code"' } });
  }

  await pool.query(
    `UPDATE device_codes SET status = 'denied'
     WHERE user_code = ? AND status = 'pending'`,
    [user_code]
  );
  res.json({ ok: true });
});

router.post('/poll', async (req, res) => {
  const { device_code } = req.body || {};
  if (!device_code) {
    return res.status(400).json({ error: { code: 'invalid_request', message: 'Missing "device_code"' } });
  }

  const [[row]] = await pool.query('SELECT * FROM device_codes WHERE device_code = ?', [device_code]);
  if (!row) {
    return res.status(404).json({ error: { code: 'invalid_device_code', message: 'Device code not recognized.' } });
  }

  if (row.status === 'pending' && row.expires_at <= new Date()) {
    await pool.query(`UPDATE device_codes SET status = 'expired' WHERE device_code = ?`, [device_code]);
    return res.json({ status: 'expired' });
  }

  if (row.status === 'pending') {
    return res.json({ status: 'pending' });
  }

  if (row.status === 'approved') {
    const [[user]] = await pool.query('SELECT id, login FROM users WHERE id = ?', [row.user_id]);
    await pool.query('DELETE FROM device_codes WHERE device_code = ?', [device_code]);
    const accessToken = issueSessionToken(user);
    return res.json({ status: 'approved', access_token: accessToken, token_type: 'bearer', login: user.login });
  }

  // denied or already-expired
  res.json({ status: row.status });
});

module.exports = router;
