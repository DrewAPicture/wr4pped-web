const crypto = require('crypto');
const fs = require('fs');
const express = require('express');
const { pool } = require('../db');
const { templatePath } = require('../templates');
const { validateBlob } = require('../blob-schema');
const asyncHandler = require('../async-handler');

const router = express.Router();

// JSON.stringify doesn't escape "</script>", so gist data could close the
// data <script> tag and inject markup. Escape the characters that matter inside
// a script element; JSON.parse turns them back into the same strings.
function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

// Templates build parts of the page from gist data with innerHTML, so a page's
// own scripts are the only ones allowed to run: each gets a per-request nonce,
// and inline event handlers or injected scripts are blocked.
function contentSecurityPolicy(nonce) {
  return [
    "default-src 'self'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

router.get(
  '/:slug',
  asyncHandler(async (req, res) => {
    const [[page]] = await pool.query('SELECT kind, theme, data FROM wrapped_pages WHERE slug = ?', [
      req.params.slug,
    ]);
    if (!page) return res.status(404).send('Not found');

    // Pages published before schema validation existed are checked again here,
    // so stored data that wouldn't pass today is never rendered.
    let data = page.data;
    try {
      if (typeof data === 'string') data = JSON.parse(data); // MariaDB returns JSON columns as text
      validateBlob(page.kind, data);
    } catch {
      return res.status(422).send('This page needs to be republished from a valid wr4pped gist.');
    }

    const file = templatePath(page.kind, page.theme);
    let html;
    try {
      if (!file) throw new Error('Invalid template name');
      html = fs.readFileSync(file, 'utf8');
    } catch {
      return res.status(500).send('Template missing for this page');
    }

    const nonce = crypto.randomBytes(16).toString('base64');
    // Add nonces before inserting data, so only the template's own tags get one.
    html = html.replace(/<script\b/gi, `<script nonce="${nonce}"`);
    // A replacer function keeps "$&"-style sequences in the data literal.
    const dataJson = jsonForScript(data);
    html = html.replace('__DATA__', () => dataJson);

    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Content-Security-Policy', contentSecurityPolicy(nonce));
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.send(html);
  })
);

module.exports = router;
