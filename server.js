const fs = require('fs');
const http = require('http');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { initSchema } = require('./src/db');
const authRoutes = require('./src/routes/auth');
const apiRoutes = require('./src/routes/api');
const publicRoutes = require('./src/routes/public');
const { requireAuth } = require('./src/session');

const app = express();
const port = process.env.PORT || 3000;

// Behind a reverse proxy, req.ip (used by the publish API's per-IP rate limits) is the
// proxy's address unless Express is told to trust it. Opt in with TRUST_PROXY: a hop
// count ("1") or any other value Express's "trust proxy" setting accepts ("loopback", a
// subnet list). Unset means X-Forwarded-For is ignored, since clients can forge it.
if (process.env.TRUST_PROXY) {
  const trust = process.env.TRUST_PROXY.trim();
  const lower = trust.toLowerCase();
  // Express compiles any other string as an address/subnet list, so "true"/"false" must be
  // passed as booleans or it throws "invalid IP address" at startup.
  app.set(
    'trust proxy',
    /^\d+$/.test(trust) ? Number(trust) : lower === 'true' ? true : lower === 'false' ? false : trust
  );
}

// POST /api/wraps carries the whole data blob, so only that route gets a larger body limit.
// It's registered before the global parser, which then skips the already-parsed body.
app.post('/api/wraps', express.json({ limit: '1mb' }));
app.use(express.json());
app.use(cookieParser());
// The homepage and dashboard HTML live in pages/, not public/, so they're only reachable
// through the routes below (with stamped asset URLs and the dashboard's login check).
// The old URLs redirect before static, and index: false keeps "/" on its route, so stale
// copies left in public/ by an earlier deploy are never served. Static also skips any .html
// path (checked decoded, as static resolves it), so /%69ndex.html or //index.html can't
// reach a stale copy either.
app.get('/index.html', (req, res) => res.redirect(301, '/'));
app.get('/dashboard.html', (req, res) => res.redirect(301, '/dashboard'));
const serveStatic = express.static(path.join(__dirname, 'public'), { index: false });
app.use((req, res, next) => {
  let decoded;
  try {
    decoded = decodeURIComponent(req.path);
  } catch {
    return next();
  }
  if (/\.html$/i.test(decoded)) return next();
  serveStatic(req, res, next);
});

// Cache-busting: local .css/.js URLs in the homepage and dashboard get ?v=<boot time>, so
// each deploy (which restarts the app) changes them and no cache can pair new HTML with an
// old stylesheet or script. The HTML itself is no-cache so it's always revalidated.
const ASSET_VERSION = Date.now().toString(36);
const pages = {};
for (const name of ['index.html', 'dashboard.html']) {
  pages[name] = fs
    .readFileSync(path.join(__dirname, 'pages', name), 'utf8')
    .replace(/\b(href|src)="(\/[^"?#]+\.(?:css|js))"/g, `$1="$2?v=${ASSET_VERSION}"`);
}
function sendPage(res, name) {
  res.set('Cache-Control', 'no-cache').type('html').send(pages[name]);
}

app.use('/auth', authRoutes);
app.use('/api', apiRoutes);
app.use('/w', publicRoutes);

app.get('/dashboard', requireAuth, (req, res) => {
  sendPage(res, 'dashboard.html');
});

app.get('/', (req, res) => {
  sendPage(res, 'index.html');
});

// Last-resort handler for errors passed to next(), including rejected async handlers.
// Client errors raised by middleware (bad JSON body, oversized body, malformed URL)
// carry a 4xx status; keep it rather than reporting them as server errors.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const errStatus = err.status || err.statusCode;
  const isClientError = Number.isInteger(errStatus) && errStatus >= 400 && errStatus < 500;
  const status = isClientError ? errStatus : 500;
  if (!isClientError) console.error('Unhandled request error:', err);
  const message = isClientError ? http.STATUS_CODES[status] || 'Bad request' : 'Something went wrong';
  // The skill-facing publish API uses structured { error: { code, message } } errors.
  if (req.path === '/api/wraps' || req.path.startsWith('/api/wraps/')) {
    const code = status === 413 ? 'payload_too_large' : isClientError ? 'invalid_request' : 'internal_error';
    return res.status(status).json({ error: { code, message } });
  }
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(status).json({ error: message });
  }
  res.status(status).send(message);
});

async function start() {
  try {
    await initSchema();
    console.log('Database schema ready.');
  } catch (err) {
    console.error('Failed to initialize database schema:', err);
    process.exit(1);
  }

  app.listen(port, () => console.log(`wr4pped listening on ${port}`));
}

start();
