const jwt = require('jsonwebtoken');

const COOKIE_NAME = 'wr4pped_session';

function issueSessionCookie(res, user) {
  const token = jwt.sign(
    { userId: user.id, login: user.login, typ: 'session' },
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
    const claims = jwt.verify(token, process.env.SESSION_SECRET);
    // Cookies issued before the typ claim existed have none; treat those as browser sessions
    // so already-logged-in users aren't signed out. Only CLI bearer tokens are refused here.
    if (claims.typ !== undefined && claims.typ !== 'session') {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }
    req.user = claims;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

// Bearer token for non-browser callers (e.g. the publish skill's device flow) that have nowhere
// to store a cookie. Tagged typ 'cli' so it's only accepted by requireBearerAuth, never as a
// browser session cookie — and session cookies are never accepted as bearer tokens.
function issueSessionToken(user) {
  return jwt.sign({ userId: user.id, login: user.login, typ: 'cli' }, process.env.SESSION_SECRET, {
    expiresIn: '30d',
  });
}

function requireBearerAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) {
    return res.status(401).json({ error: { code: 'unauthorized', message: 'Missing or malformed Authorization header' } });
  }
  try {
    const claims = jwt.verify(token, process.env.SESSION_SECRET);
    if (claims.typ !== 'cli') {
      return res.status(401).json({ error: { code: 'unauthorized', message: 'Access token invalid or expired' } });
    }
    req.user = claims;
    next();
  } catch {
    return res.status(401).json({ error: { code: 'unauthorized', message: 'Access token invalid or expired' } });
  }
}

module.exports = {
  COOKIE_NAME,
  issueSessionCookie,
  clearSessionCookie,
  requireAuth,
  issueSessionToken,
  requireBearerAuth,
};
