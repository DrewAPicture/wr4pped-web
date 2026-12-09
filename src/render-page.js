const crypto = require('crypto');
const fs = require('fs');
const { templatePath } = require('./templates');
const { validateBlob } = require('./blob-schema');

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

// Escapes text for an HTML attribute value or text node.
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// Social preview tags. Templates are fragments shared with the wr4pped skill (no <head> of
// their own), so these go at the very top, where the parser puts them in the head.
function metaTags({ title, description, url, image, imageWidth, imageHeight }) {
  const tag = (attr, name, content) => `<meta ${attr}="${name}" content="${escapeHtml(content)}">`;
  return [
    tag('property', 'og:type', 'website'),
    tag('property', 'og:site_name', 'wr4pped'),
    tag('property', 'og:title', title),
    tag('property', 'og:description', description),
    tag('property', 'og:url', url),
    tag('property', 'og:image', image),
    tag('property', 'og:image:width', imageWidth),
    tag('property', 'og:image:height', imageHeight),
    tag('property', 'og:image:alt', title),
    tag('name', 'twitter:card', 'summary_large_image'),
    tag('name', 'twitter:title', title),
    tag('name', 'twitter:description', description),
    tag('name', 'twitter:image', image),
    tag('name', 'description', description),
  ].join('\n');
}

// Parses (MariaDB returns JSON columns as text) and validates stored wrap data. Data
// published before schema validation existed is checked again on every use, so stored
// data that wouldn't pass today is never rendered. Returns null when it doesn't pass.
function validStoredData(kind, data) {
  try {
    if (typeof data === 'string') data = JSON.parse(data);
    validateBlob(kind, data);
    return data;
  } catch {
    return null;
  }
}

// Renders a validated wrap into a theme template and sends it. Shared by both kinds of
// /w/<slug> page so they get the same escaping and CSP. `meta` is optional.
function renderWrapPage(res, { kind, theme, data, meta }) {
  const file = templatePath(kind, theme);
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
  if (meta) html = `${metaTags(meta)}\n${html}`;

  res.set('Content-Type', 'text/html; charset=utf-8');
  res.set('Content-Security-Policy', contentSecurityPolicy(nonce));
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  // Each view gets its own theme (and nonce), so don't let caches reuse a response.
  res.set('Cache-Control', 'no-store');
  res.send(html);
}

module.exports = { jsonForScript, contentSecurityPolicy, escapeHtml, validStoredData, renderWrapPage };
