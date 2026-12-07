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
