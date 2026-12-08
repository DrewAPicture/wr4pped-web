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

app.use(express.json());
app.use(cookieParser());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/auth', authRoutes);
app.use('/api', apiRoutes);
app.use('/w', publicRoutes);

app.get('/dashboard', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Last-resort handler for errors passed to next(), including rejected async handlers.
app.use((err, req, res, next) => {
  console.error('Unhandled request error:', err);
  if (res.headersSent) return next(err);
  if (req.originalUrl.startsWith('/api/')) {
    return res.status(500).json({ error: 'Something went wrong' });
  }
  res.status(500).send('Something went wrong');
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
