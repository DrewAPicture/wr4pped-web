const http = require('http');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const { initSchema } = require('./src/db');
const authRoutes = require('./src/routes/auth');
const apiRoutes = require('./src/routes/api');
const deviceRoutes = require('./src/routes/device');
const publicRoutes = require('./src/routes/public');
const wrapsRoutes = require('./src/routes/wraps');
const { requireAuth } = require('./src/session');

const app = express();
const port = process.env.PORT || 3000;

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/auth', authRoutes);
app.use('/api', apiRoutes);
app.use('/api/auth/device', deviceRoutes);
app.use('/w', publicRoutes);

app.get('/dashboard', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

app.get('/device', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'device.html'));
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Registered last: a three-segment catch-all at the app root (/<login>/<kindCode>/<year>),
// so it never shadows the more specific routes above.
app.use('/', wrapsRoutes);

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
