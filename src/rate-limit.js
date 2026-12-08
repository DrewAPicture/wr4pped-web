// Small in-memory, fixed-window, per-IP rate limiter for the unauthenticated publish API.
// Counters live in this process only: they reset on restart and aren't shared between
// instances, which is enough to blunt scripted abuse of a single small app.
//
// Keys on req.ip. Behind a reverse proxy req.ip is the proxy's address unless Express's
// "trust proxy" setting is configured (see TRUST_PROXY in server.js and the README); it is
// never read from X-Forwarded-For directly, since any client can set that header.

const MAX_TRACKED_KEYS = 10000;

function createRateLimiter({ windowMs, max, now = Date.now }) {
  const hits = new Map(); // key -> { count, resetAt }

  function prune(t) {
    for (const [key, entry] of hits) {
      if (entry.resetAt <= t) hits.delete(key);
    }
  }

  const sweep = setInterval(() => prune(now()), windowMs);
  if (sweep.unref) sweep.unref();

  function middleware(req, res, next) {
    const t = now();
    const key = req.ip || 'unknown';
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      // Bound memory under a flood of distinct addresses: drop expired windows first, and
      // if that isn't enough, start over rather than grow without limit.
      if (hits.size >= MAX_TRACKED_KEYS) {
        prune(t);
        if (hits.size >= MAX_TRACKED_KEYS) hits.clear();
      }
      entry = { count: 0, resetAt: t + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - t) / 1000));
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: { code: 'rate_limited', message: `Too many requests; try again in ${retryAfter} seconds.` },
      });
    }
    next();
  }

  middleware.reset = () => hits.clear();
  return middleware;
}

module.exports = { createRateLimiter };
