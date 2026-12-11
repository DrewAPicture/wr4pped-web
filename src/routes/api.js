const crypto = require('crypto');
const express = require('express');
const { pool } = require('../db');
const { requireAuth } = require('../session');
const {
  extractGistId,
  fetchGist,
  extractJsonFile,
  validateWrappedBlob,
  GITHUB_LOGIN_RE,
} = require('../github');
const { assertKnownKind, themesForKind } = require('../templates');
const { purgeOgImages } = require('../og-image');
const asyncHandler = require('../async-handler');
const { createRateLimiter } = require('../rate-limit');
const { unusedWrapId } = require('../wrap-id');

const router = express.Router();

// Tries at an insert that hits a duplicate key (a wrap ID taken by a concurrent publish, or
// a racing first publish of the same wrap) before giving up.
const INSERT_ATTEMPTS = 3;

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

    const data = JSON.stringify(blob);
    let slug;
    for (let attempt = 1; ; attempt++) {
      const [[existing]] = await pool.query(
        'SELECT id, slug FROM wrapped_pages WHERE user_id = ? AND gist_id = ?',
        [req.user.userId, gistId]
      );
      if (existing) {
        // A republish of the same gist keeps its ID.
        slug = existing.slug;
        await pool.query('UPDATE wrapped_pages SET data = ?, updated_at = NOW() WHERE id = ?', [data, existing.id]);
        break;
      }
      slug = await unusedWrapId(pool);
      try {
        await pool.query(
          `INSERT INTO wrapped_pages (user_id, gist_id, slug, kind, data)
           VALUES (?, ?, ?, ?, ?)`,
          [req.user.userId, gistId, slug, kind, data]
        );
        break;
      } catch (err) {
        // Either the ID was taken meanwhile or a concurrent publish of the same gist won
        // the insert; the next pass picks a new ID or finds that row and updates it.
        if (err && err.code === 'ER_DUP_ENTRY' && attempt < INSERT_ATTEMPTS) continue;
        throw err;
      }
    }

    res.json({ slug, url: `/w/${slug}`, kind });
  } catch (err) {
    console.error('Publish failed:', err);
    // Database errors are ours, not the user's, and their messages name tables and keys.
    if (err && err.sqlState) return res.status(500).json({ error: 'Something went wrong' });
    res.status(400).json({ error: err.message || 'Failed to publish gist' });
  }
});

router.get('/pages', requireAuth, asyncHandler(async (req, res) => {
  const [rows] = await pool.query(
    'SELECT id, slug, kind, created_at, updated_at FROM wrapped_pages WHERE user_id = ? ORDER BY updated_at DESC',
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

// --- Skill publish/unpublish flow: gist challenge -> code -> POST /api/wraps[/unpublish] --
// See README "Publishing and unpublishing from the skill" for the contract and threat model.

const VERIFY_FILE = 'wr4pped-verify.txt';
const VERIFY_PREFIX = 'wr4pped-verify:';
const CHALLENGE_TTL_SECONDS = 600;
const CODE_TTL_SECONDS = 300;
// What a challenge, and the code it yields, can be used for. A code works only on its own
// action's endpoint, so a publish code can never unpublish and vice versa.
const ACTIONS = ['publish', 'unpublish'];
// GitHub fetches one challenge may trigger. Each verify that gets past the secret check
// spends one before the fetch, so a challenge allows at most this many failed verifies.
const MAX_VERIFY_ATTEMPTS = 5;
// Tries at a publish or unpublish transaction when it hits a deadlock or duplicate key
// before giving up with 409 conflict.
const TX_ATTEMPTS = 3;
// 32 random bytes, hex-encoded: the format of every challenge, secret and code.
const TOKEN_RE = /^[a-f0-9]{64}$/;

const challengeLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 10 });
const verifyLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 20 });
const publishLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30 });
const unpublishLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 30 });

function randomToken() {
  return crypto.randomBytes(32).toString('hex');
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

// Constant-time comparison of two hex digests.
function hashesEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function verifyContent(action, challenge) {
  return `${VERIFY_PREFIX}${action}:${challenge}`;
}

function invalidCode(res) {
  return apiError(res, 401, 'invalid_code', 'Code is invalid, expired, already used, or for a different action. Verify a new challenge.');
}

// Looks up a live, verified code for `action`. Returns the grant (challenge, GitHub id and
// login of the verified gist owner) or null.
async function findGrant(code, action) {
  if (typeof code !== 'string' || !TOKEN_RE.test(code)) return null;
  const codeHash = sha256Hex(code);
  const [[grant]] = await pool.query(
    `SELECT challenge, code_hash, github_id, login FROM wrap_challenges
     WHERE code_hash = ? AND action = ? AND status = 'verified' AND code_expires_at > UTC_TIMESTAMP()`,
    [codeHash, action]
  );
  return grant && hashesEqual(grant.code_hash, codeHash) ? grant : null;
}

// Consumes a grant's code inside the caller's transaction: a concurrent request with the
// same code blocks on this row and then matches nothing; a failed transaction rolls it back.
async function consumeGrant(connection, grant, action) {
  const [consumed] = await connection.query(
    `UPDATE wrap_challenges SET status = 'used'
     WHERE challenge = ? AND action = ? AND status = 'verified' AND code_expires_at > UTC_TIMESTAMP()`,
    [grant.challenge, action]
  );
  return consumed.affectedRows === 1;
}

// Runs `attempt(connection)` as a transaction, retrying deadlocks and duplicate keys a few
// times. Returns { outcome } or { conflict: true } when it kept colliding.
async function runTransaction(attempt) {
  const connection = await pool.getConnection();
  try {
    for (let n = 1; ; n++) {
      try {
        return { outcome: await attempt(connection) };
      } catch (err) {
        await connection.rollback().catch(() => {});
        // SELECT ... FOR UPDATE on a missing row takes a gap lock, so two first-time
        // publishes (even for different accounts) can deadlock at their INSERTs, and two
        // for the same account/year, or two drawing the same new wrap ID, can hit a
        // duplicate key. All roll back cleanly with the code unconsumed, so retry the
        // whole transaction a couple of times here.
        const retryable = err && ['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK'].includes(err.code);
        if (retryable && n < TX_ATTEMPTS) continue;
        // Still colliding (or a lock wait timed out): the loser can just retry.
        if (err && ['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(err.code)) {
          return { conflict: true };
        }
        throw err;
      }
    }
  } finally {
    connection.release();
  }
}

// Trailing slashes are dropped so "https://wr4pped.dev/" doesn't yield "//w/..." URLs.
function publicUrl(path) {
  return `${(process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '')}${path}`;
}

// 1. Issue a challenge for one action. The secret is returned once and only its hash is
// stored, so the challenge string (which ends up in a gist) is useless without it.
router.post(
  '/wraps/challenge',
  challengeLimiter,
  asyncHandler(async (req, res) => {
    // Opportunistic cleanup of rows whose challenge and code have both expired.
    await pool
      .query(
        `DELETE FROM wrap_challenges
         WHERE expires_at < UTC_TIMESTAMP()
           AND (code_expires_at IS NULL OR code_expires_at < UTC_TIMESTAMP())
         LIMIT 500`
      )
      .catch((err) => console.error('Cleaning up expired publish challenges failed:', err));

    const { action } = req.body || {};
    if (!ACTIONS.includes(action)) {
      return apiError(res, 400, 'invalid_request', `"action" must be one of: ${ACTIONS.join(', ')}`);
    }

    const challenge = randomToken();
    const secret = randomToken();
    await pool.query(
      `INSERT INTO wrap_challenges (challenge, action, secret_hash, status, expires_at, created_at)
       VALUES (?, ?, ?, 'pending', UTC_TIMESTAMP() + INTERVAL ? SECOND, UTC_TIMESTAMP())`,
      [challenge, action, sha256Hex(secret), CHALLENGE_TTL_SECONDS]
    );
    res.json({
      challenge,
      secret,
      action,
      verifyFile: VERIFY_FILE,
      verifyContent: verifyContent(action, challenge),
      expiresIn: CHALLENGE_TTL_SECONDS,
    });
  })
);

// 3. Verify the challenge gist and hand out a single-use code, for the challenge's action,
// bound to the gist's owner.
router.post(
  '/wraps/verify',
  verifyLimiter,
  asyncHandler(async (req, res) => {
    const { challenge, secret, gistId: gistInput } = req.body || {};
    const invalidChallenge = () =>
      apiError(res, 400, 'invalid_challenge', 'Challenge is unknown, expired, already used, or the secret is wrong. Request a new challenge.');

    if (typeof gistInput !== 'string' || gistInput.length > 512) {
      return apiError(res, 400, 'invalid_request', 'Missing "gistId" (a gist ID or URL)');
    }
    let gistId;
    try {
      gistId = extractGistId(gistInput);
    } catch (err) {
      return apiError(res, 400, 'invalid_request', err.message);
    }
    if (gistId.length > 64) return apiError(res, 400, 'invalid_request', '"gistId" is too long');

    if (typeof challenge !== 'string' || typeof secret !== 'string' || !TOKEN_RE.test(challenge) || !TOKEN_RE.test(secret)) {
      return invalidChallenge();
    }
    const secretHash = sha256Hex(secret);
    const [[row]] = await pool.query(
      `SELECT action, secret_hash, status, expires_at > UTC_TIMESTAMP() AS live
       FROM wrap_challenges WHERE challenge = ?`,
      [challenge]
    );
    // Same response whichever check fails, so callers can't probe challenge state.
    const secretOk = hashesEqual(row ? row.secret_hash : sha256Hex(''), secretHash);
    if (!row || !secretOk || row.status !== 'pending' || !Number(row.live)) return invalidChallenge();

    // Spend an attempt atomically before calling GitHub, so concurrent verifies can't exceed
    // the cap. Once it's spent the challenge is unusable (invalid_challenge, like any other).
    const [spent] = await pool.query(
      `UPDATE wrap_challenges SET attempts = attempts + 1
       WHERE challenge = ? AND secret_hash = ? AND status = 'pending' AND expires_at > UTC_TIMESTAMP()
         AND attempts < ?`,
      [challenge, secretHash, MAX_VERIFY_ATTEMPTS]
    );
    if (spent.affectedRows !== 1) return invalidChallenge();

    let gist;
    try {
      gist = await fetchGist(gistId);
    } catch (err) {
      if (err.notFound) {
        return apiError(res, 404, 'gist_not_found', 'GitHub says that gist does not exist. Check the gist ID and try again.');
      }
      console.error('Verify: gist fetch failed:', err.message);
      return apiError(res, 502, 'github_unavailable', "Couldn't fetch the gist from GitHub right now; try again shortly.");
    }

    const files = gist && typeof gist.files === 'object' && gist.files ? gist.files : {};
    const file = Object.prototype.hasOwnProperty.call(files, VERIFY_FILE) ? files[VERIFY_FILE] : null;
    const owner = gist && gist.owner;
    if (!file || typeof file.content !== 'string' || file.truncated || file.content.trim() !== verifyContent(row.action, challenge)) {
      return apiError(res, 422, 'verification_failed', `The gist must contain a file named ${VERIFY_FILE} whose content is exactly the verifyContent from the challenge.`);
    }
    if (!owner || !Number.isSafeInteger(owner.id) || owner.id <= 0 || typeof owner.login !== 'string' || !GITHUB_LOGIN_RE.test(owner.login)) {
      return apiError(res, 422, 'verification_failed', "Couldn't determine the gist's owner.");
    }

    // Single-use transition: only one verify can move this challenge out of 'pending', and
    // only while it is unexpired and the secret still matches.
    const code = randomToken();
    const [result] = await pool.query(
      `UPDATE wrap_challenges
       SET status = 'verified', github_id = ?, login = ?, code_hash = ?,
           code_expires_at = UTC_TIMESTAMP() + INTERVAL ? SECOND
       WHERE challenge = ? AND secret_hash = ? AND status = 'pending' AND expires_at > UTC_TIMESTAMP()`,
      [owner.id, owner.login, sha256Hex(code), CODE_TTL_SECONDS, challenge, secretHash]
    );
    if (result.affectedRows !== 1) return invalidChallenge();

    res.json({ code, action: row.action, login: owner.login, expiresIn: CODE_TTL_SECONDS });
  })
);

// 4. Publish a blob with a publish code. The wrap is stored under the verified gist owner's
// GitHub account id and served at a random /w/<id> that a republish of the same kind and
// year keeps; the code is consumed only when the publish commits.
router.post(
  '/wraps',
  publishLimiter,
  asyncHandler(async (req, res) => {
    const { code, blob } = req.body || {};
    const grant = await findGrant(code, 'publish');
    if (!grant) return invalidCode(res);

    let kind;
    try {
      kind = validateWrappedBlob(blob);
    } catch (err) {
      return apiError(res, 422, 'invalid_schema', err.message);
    }
    // Only kinds with a payload table and a route are publishable this way.
    if (kind !== 'github') {
      return apiError(res, 422, 'invalid_schema', `Kind "${String(kind).slice(0, 40)}" can't be published via /api/wraps.`);
    }
    if (!/^\d{4}$/.test(String(blob.year))) {
      return apiError(res, 422, 'invalid_schema', 'Blob "year" must be a four-digit year');
    }
    if (typeof blob.login !== 'string' || blob.login.toLowerCase() !== grant.login.toLowerCase()) {
      return apiError(res, 403, 'owner_mismatch', `This code can only publish a wrap for ${grant.login}, the verified gist owner; the blob is for ${String(blob.login).slice(0, 40)}.`);
    }

    const githubId = String(grant.github_id);
    const login = grant.login; // GitHub's casing, from the verified gist owner
    const year = Number(blob.year);
    const dataJson = JSON.stringify(blob);

    // One attempt at the whole publish, as a transaction. Returns null if the code turned out
    // to be already consumed, else the wrap's ID and whether an existing wrap was updated.
    const { outcome, conflict } = await runTransaction(async (connection) => {
      await connection.beginTransaction();
      if (!(await consumeGrant(connection, grant, 'publish'))) {
        await connection.rollback();
        return null;
      }

      const [[existing]] = await connection.query(
        'SELECT id, slug FROM wrap_profiles WHERE kind = ? AND github_id = ? AND year = ? FOR UPDATE',
        [kind, githubId, year]
      );

      let profileId;
      let slug;
      if (existing) {
        profileId = existing.id;
        slug = existing.slug;
        await connection.query('UPDATE wrap_profiles SET login = ?, updated_at = NOW() WHERE id = ?', [login, profileId]);
        // Upsert, so a profile whose data row is somehow missing gets one rather than
        // reporting success while the page 404s.
        await connection.query(
          'INSERT INTO github_wrap_data (wrap_profile_id, data) VALUES (?, ?) ON DUPLICATE KEY UPDATE data = VALUES(data)',
          [profileId, dataJson]
        );
      } else {
        slug = await unusedWrapId(connection);
        const [insertResult] = await connection.query(
          'INSERT INTO wrap_profiles (kind, github_id, login, year, slug) VALUES (?, ?, ?, ?, ?)',
          [kind, githubId, login, year, slug]
        );
        profileId = insertResult.insertId;
        await connection.query('INSERT INTO github_wrap_data (wrap_profile_id, data) VALUES (?, ?)', [profileId, dataJson]);
      }

      // Follow a rename: the account's other years show its current login in the ticker
      // too. updated_at is kept so they don't jump to the top of the recent-wraps feed.
      await connection.query(
        'UPDATE wrap_profiles SET login = ?, updated_at = updated_at WHERE kind = ? AND github_id = ? AND id <> ?',
        [login, kind, githubId, profileId]
      );

      await connection.commit();
      return { slug, updated: Boolean(existing) };
    });
    if (conflict) {
      return apiError(res, 409, 'conflict', 'Another publish for this wrap happened at the same moment; try again.');
    }
    if (!outcome) return invalidCode(res);

    res.json({
      url: publicUrl(`/w/${outcome.slug}`),
      importedAt: new Date().toISOString(),
      updated: outcome.updated,
    });
  })
);

// 5. Unpublish the verified owner's wrap of a kind and year with an unpublish code. The wrap
// is deleted outright (its payload row cascades), so its /w/<id> link 404s for good and a
// later publish gets a new ID. The code is consumed even when there was nothing to delete.
router.post(
  '/wraps/unpublish',
  unpublishLimiter,
  asyncHandler(async (req, res) => {
    const { code, kind, year } = req.body || {};
    const grant = await findGrant(code, 'unpublish');
    if (!grant) return invalidCode(res);

    try {
      assertKnownKind(kind);
    } catch (err) {
      return apiError(res, 400, 'invalid_request', err.message);
    }
    if (!/^\d{4}$/.test(String(year))) {
      return apiError(res, 400, 'invalid_request', '"year" must be a four-digit year');
    }
    const githubId = String(grant.github_id);
    const wrapYear = Number(year);

    // Returns null if the code turned out to be already consumed, else the deleted wrap's
    // ID (null when there was no wrap).
    const { outcome, conflict } = await runTransaction(async (connection) => {
      await connection.beginTransaction();
      if (!(await consumeGrant(connection, grant, 'unpublish'))) {
        await connection.rollback();
        return null;
      }
      const [[existing]] = await connection.query(
        'SELECT id, slug FROM wrap_profiles WHERE kind = ? AND github_id = ? AND year = ? FOR UPDATE',
        [kind, githubId, wrapYear]
      );
      if (existing) await connection.query('DELETE FROM wrap_profiles WHERE id = ?', [existing.id]);
      await connection.commit();
      return { slug: existing ? existing.slug : null };
    });
    if (conflict) {
      return apiError(res, 409, 'conflict', 'Another change to this wrap happened at the same moment; try again.');
    }
    if (!outcome) return invalidCode(res);
    if (!outcome.slug) {
      return apiError(res, 404, 'not_published', `${grant.login} has no ${kind} wrap for ${wrapYear} on wr4pped.dev.`);
    }

    // After commit and best effort: the page and og.png already 404 without the row, so a
    // leftover image is only disk clutter.
    await purgeOgImages(outcome.slug).catch((err) => console.error('Purging social preview images failed:', err.message));

    res.json({ unpublished: true, kind, year: wrapYear, url: publicUrl(`/w/${outcome.slug}`) });
  })
);

// Public, unauthenticated feed powering the homepage ticker — never exposes payload data.
router.get('/wraps/recent', async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
    const [rows] = await pool.query(
      // A login can pass to another account after a rename. Leave out rows whose login a
      // different account has published under more recently, so a wrap is never shown
      // under someone else's name and avatar. login's collation is case-insensitive.
      // Compare against the account's latest publish under that login, not this row's own
      // updated_at: the rename-follow keeps older years' updated_at, so they would
      // otherwise lose to a stale row the previous holder of the login left behind.
      `SELECT wp.kind, wp.login, wp.year, wp.slug, wp.updated_at
       FROM wrap_profiles wp
       WHERE NOT EXISTS (
         SELECT 1 FROM wrap_profiles newer
         WHERE newer.login = wp.login AND newer.github_id <> wp.github_id
           AND newer.updated_at > (
             SELECT MAX(mine.updated_at) FROM wrap_profiles mine
             WHERE mine.login = wp.login AND mine.github_id = wp.github_id
           )
       )
       ORDER BY wp.updated_at DESC LIMIT ?`,
      [limit]
    );
    // Pages pick a random theme per view; the ticker picks one per entry and links to the
    // page pinned to it with ?theme=, so the name shown is the theme the link opens.
    const themesByKind = new Map();
    const wraps = rows.map((r) => {
      if (!themesByKind.has(r.kind)) {
        let themes = [];
        try {
          themes = themesForKind(r.kind);
        } catch {
          // A kind with no templates: list the wrap without a theme.
        }
        themesByKind.set(r.kind, themes);
      }
      const themes = themesByKind.get(r.kind);
      const theme = themes.length ? themes[crypto.randomInt(themes.length)] : null;
      return {
        kind: r.kind,
        login: r.login,
        year: r.year,
        theme,
        url: publicUrl(`/w/${r.slug}${theme ? `?theme=${encodeURIComponent(theme)}` : ''}`),
        importedAt: r.updated_at,
      };
    });
    res.json({ wraps });
  } catch (err) {
    console.error('Listing recent wraps failed:', err);
    apiError(res, 500, 'internal_error', 'Failed to list recent wraps');
  }
});

module.exports = router;
