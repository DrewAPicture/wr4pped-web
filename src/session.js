const jwt = require('jsonwebtoken');

const COOKIE_NAME = 'wr4pped_session';

function issueSessionCookie(res, user) {
  const token = jwt.sign(
    { userId: user.id, login: user.login },
    process.env.SESSION_SECRET,
    { expiresIn: '30d' }
  );
  res.cookie(COOKIE_NAME, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    maxAge: 30 * 24 * 60 * 60 * 1000,
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE_NAME);
}

function requireAuth(req, res, next) {
  const token = req.cookies[COOKIE_NAME];
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    req.user = jwt.verify(token, process.env.SESSION_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

module.exports = { COOKIE_NAME, issueSessionCookie, clearSessionCookie, requireAuth };
