// Small in-memory, fixed-window, per-IP rate limiter for the unauthenticated publish API.
// Counters live in this process only: they reset on restart and aren't shared between
// instances, which is enough to blunt scripted abuse of a single small app.
//
// Keys on req.ip. Behind a reverse proxy req.ip is the proxy's address unless Express's
// "trust proxy" setting is configured (see TRUST_PROXY in server.js and the README); it is
// never read from X-Forwarded-For directly, since any client can set that header.

const net = require('net');

const MAX_TRACKED_KEYS = 10000;

// Expands a valid IPv6 address to its eight 16-bit groups, as numbers. An embedded dotted
// IPv4 tail ("::ffff:1.2.3.4") counts as the last two groups.
function ipv6Groups(addr) {
  let text = addr;
  const dotted = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const [a, b, c, d] = dotted[2].split('.').map(Number);
    text = `${dotted[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = text.split('::');
  const headGroups = head ? head.split(':') : [];
  let groups = headGroups;
  if (tail !== undefined) {
    const tailGroups = tail ? tail.split(':') : [];
    const fill = Math.max(0, 8 - headGroups.length - tailGroups.length);
    groups = [...headGroups, ...Array(fill).fill('0'), ...tailGroups];
  }
  return groups.map((g) => parseInt(g, 16) || 0);
}

// The bucket a client address counts against. A single IPv6 host typically controls a whole
// /64, so IPv6 clients share one bucket per /64 rather than getting billions of fresh ones.
// IPv4, and IPv4 written as IPv6 (mapped "::ffff:1.2.3.4" or "::ffff:102:304", or the
// deprecated compatible "::1.2.3.4"), keys on the full IPv4 address.
function clientKey(ip) {
  if (!ip) return 'unknown';
  const addr = String(ip).split('%')[0]; // drop any zone id
  if (!net.isIPv6(addr)) return addr;
  const g = ipv6Groups(addr);
  const zeroPrefix = g.slice(0, 5).every((x) => x === 0);
  const mapped = zeroPrefix && g[5] === 0xffff;
  // "::" and "::1" also have six zero groups; only treat it as IPv4-compatible when it
  // actually holds an IPv4 address (dotted form, or a non-zero upper half).
  const compatible = zeroPrefix && g[5] === 0 && (/\./.test(addr) || g[6] !== 0);
  if (mapped || compatible) {
    return [g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff].join('.');
  }
  return `${g.slice(0, 4).map((x) => x.toString(16)).join(':')}::/64`;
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
