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

// Accept the code however it was typed: lowercase, spaced, or without the dash.
function normalizeUserCode(input) {
  const chars = input.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return chars.length === 8 ? `${chars.slice(0, 4)}-${chars.slice(4)}` : chars;
}

function apiError(res, status, code, message) {
  return res.status(status).json({ error: { code, message } });
}

function serverError(res, label, err) {
  console.error(`Device flow ${label} failed:`, err);
  if (!res.headersSent) apiError(res, 500, 'internal_error', 'Something went wrong. Please try again.');
}

router.post('/start', async (req, res) => {
  try {
    const deviceCode = crypto.randomBytes(32).toString('hex');
    const ttlSeconds = CODE_TTL_MS / 1000;

    // Expired codes are never polled again; clear them out as new ones come in so the table
    // doesn't grow without bound.
    await pool.query('DELETE FROM device_codes WHERE expires_at < NOW() - INTERVAL 1 DAY');

    // Expiry is computed and compared in MySQL only (NOW()), so Node's and the DB session's
    // timezones can't disagree about it. Retry on the (very unlikely) user_code collision.
    let userCode;
    for (let attempt = 0; ; attempt++) {
      userCode = generateUserCode();
      try {
        await pool.query(
          `INSERT INTO device_codes (device_code, user_code, status, expires_at)
           VALUES (?, ?, 'pending', NOW() + INTERVAL ? SECOND)`,
          [deviceCode, userCode, ttlSeconds]
        );
        break;
      } catch (err) {
        if (err.code !== 'ER_DUP_ENTRY' || attempt >= 4) throw err;
      }
    }

    res.json({
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: `${process.env.PUBLIC_BASE_URL || ''}/device`,
      expires_in: ttlSeconds,
      interval: POLL_INTERVAL_SECONDS,
    });
  } catch (err) {
    serverError(res, 'start', err);
  }
});

router.post('/approve', requireAuth, async (req, res) => {
  const { user_code } = req.body || {};
  if (typeof user_code !== 'string' || !user_code.trim()) {
    return apiError(res, 400, 'invalid_request', 'Missing "user_code"');
  }

  try {
    const [result] = await pool.query(
      // Setting expires_at to itself stops servers that gave it an implicit
      // ON UPDATE CURRENT_TIMESTAMP (MariaDB < 10.10, or MySQL with
      // explicit_defaults_for_timestamp off) from resetting it to NOW(), which would
      // make every approval read as expired on the next poll.
      `UPDATE device_codes SET status = 'approved', user_id = ?, expires_at = expires_at
       WHERE user_code = ? AND status = 'pending' AND expires_at > NOW()`,
      [req.user.userId, normalizeUserCode(user_code)]
    );
    if (result.affectedRows === 0) {
      return apiError(res, 404, 'invalid_user_code', 'That code is unknown, expired, or already used.');
    }
    res.json({ ok: true });
  } catch (err) {
    serverError(res, 'approve', err);
  }
});

// Anyone holding the user code could equally just not approve it, so denying only needs a
// signed-in user and a still-live pending code.
router.post('/deny', requireAuth, async (req, res) => {
  const { user_code } = req.body || {};
  if (typeof user_code !== 'string' || !user_code.trim()) {
    return apiError(res, 400, 'invalid_request', 'Missing "user_code"');
  }

  try {
    const [result] = await pool.query(
      `UPDATE device_codes SET status = 'denied'
       WHERE user_code = ? AND status = 'pending' AND expires_at > NOW()`,
      [normalizeUserCode(user_code)]
    );
    if (result.affectedRows === 0) {
      return apiError(res, 404, 'invalid_user_code', 'That code is unknown, expired, or already used.');
    }
    res.json({ ok: true });
  } catch (err) {
    serverError(res, 'deny', err);
  }
});

router.post('/poll', async (req, res) => {
  const { device_code } = req.body || {};
  if (typeof device_code !== 'string' || !device_code) {
    return apiError(res, 400, 'invalid_request', 'Missing "device_code"');
  }

  try {
    const [[row]] = await pool.query(
      'SELECT status, user_id, expires_at <= NOW() AS is_expired FROM device_codes WHERE device_code = ?',
      [device_code]
    );
    if (!row) {
      return apiError(res, 404, 'invalid_device_code', 'Device code not recognized.');
    }

    // An approval also lapses once the code expires, so a token can't be collected from it later.
    if ((row.status === 'pending' || row.status === 'approved') && row.is_expired) {
      await pool.query(`UPDATE device_codes SET status = 'expired' WHERE device_code = ? AND status IN ('pending', 'approved')`, [
        device_code,
      ]);
      return res.json({ status: 'expired' });
    }

    if (row.status === 'pending') {
      return res.json({ status: 'pending' });
    }

    if (row.status === 'approved') {
      // Look up the user and sign the token before claiming the row, so a failure here leaves
      // the approval in place for the next poll instead of losing it.
      const [[user]] = await pool.query('SELECT id, login FROM users WHERE id = ?', [row.user_id]);
      if (!user) {
        return res.json({ status: 'denied' });
      }
      const accessToken = issueSessionToken(user);
      // Claim the approval atomically: of two overlapping polls, only the one whose DELETE
      // removed the row gets a token.
      const [del] = await pool.query(`DELETE FROM device_codes WHERE device_code = ? AND status = 'approved'`, [
        device_code,
      ]);
      if (del.affectedRows !== 1) {
        return apiError(res, 404, 'invalid_device_code', 'Device code not recognized.');
      }
      return res.json({ status: 'approved', access_token: accessToken, token_type: 'bearer', login: user.login });
    }

    // denied or already-expired
    res.json({ status: row.status });
  } catch (err) {
    serverError(res, 'poll', err);
  }
});

module.exports = router;
