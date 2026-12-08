// Small in-memory, fixed-window, per-IP rate limiter for the unauthenticated publish API.
// Counters live in this process only: they reset on restart and aren't shared between
// instances, which is enough to blunt scripted abuse of a single small app.
//
// Keys on req.ip. Behind a reverse proxy req.ip is the proxy's address unless Express's
// "trust proxy" setting is configured (see TRUST_PROXY in server.js and the README); it is
// never read from X-Forwarded-For directly, since any client can set that header.

const net = require('net');

const MAX_TRACKED_KEYS = 10000;

// The bucket a client address counts against. A single IPv6 host typically controls a whole
// /64, so IPv6 clients share one bucket per /64 rather than getting billions of fresh ones.
// IPv4 (including IPv4-mapped IPv6, "::ffff:1.2.3.4") keys on the full address.
function clientKey(ip) {
  if (!ip) return 'unknown';
  const addr = String(ip).split('%')[0]; // drop any zone id
  if (!net.isIPv6(addr)) return addr;
  const mapped = addr.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mapped) return mapped[1];
  const [head, tail] = addr.split('::');
  const headGroups = head ? head.split(':') : [];
  let groups = headGroups;
  if (tail !== undefined) {
    const tailGroups = tail ? tail.split(':') : [];
    const fill = Math.max(0, 8 - headGroups.length - tailGroups.length);
    groups = [...headGroups, ...Array(fill).fill('0'), ...tailGroups];
  }
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}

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
    const key = clientKey(req.ip);
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      // Re-insert so the Map stays ordered by window start (oldest first).
      hits.delete(key);
      // Bound memory under a flood of distinct addresses: drop expired windows first, then
      // evict the oldest windows one at a time. Never clear everything, which would reset
      // every other client's counter too.
      if (hits.size >= MAX_TRACKED_KEYS) prune(t);
      while (hits.size >= MAX_TRACKED_KEYS) hits.delete(hits.keys().next().value);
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

module.exports = { createRateLimiter, clientKey };
