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

// A small "get your own" link back to the homepage, added to every published page. It's
// added here rather than in the templates so they stay byte-identical with the wr4pped
// skill's copies (a wrap rendered locally by the skill doesn't link to wr4pped.dev).
// On wide screens it's fixed in the top-right corner, in the empty space beside the
// templates' 720px column. The pill is ~215px wide and 20px from the edge, so 1260px
// keeps a ~20px gap from the column even with a 17px scrollbar. Narrower than that, it
// sits in the page flow above the theme's content, right-aligned to the column, so it
// never covers anything. Styles are scoped to .wr4p-own and use the brand palette, so it
// looks the same in every theme.
// No inline event handlers: the page CSP blocks them.
const GET_YOUR_OWN_HEAD = `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;700&display=swap">
<style>
.wr4p-own{position:relative; z-index:45; max-width:720px; margin:0 auto 16px; display:flex; justify-content:flex-end}
.wr4p-own a{pointer-events:auto; display:inline-flex; align-items:center; gap:8px; padding:6px 12px 6px 8px;
  font:400 12px/1.2 "JetBrains Mono",ui-monospace,Menlo,Consolas,monospace; letter-spacing:0; text-transform:none;
  color:#E6FDFF; text-decoration:none; background:rgba(5,7,13,.9); border:1px solid rgba(0,229,255,.5);
  border-radius:999px; box-shadow:0 0 14px rgba(0,229,255,.2); transition:border-color .15s, box-shadow .15s}
.wr4p-own a:hover, .wr4p-own a:focus-visible{border-color:#FF2BD6; box-shadow:0 0 16px rgba(255,43,214,.35)}
.wr4p-own a:focus-visible{outline:2px solid #00E5FF; outline-offset:2px}
.wr4p-own img{display:block; width:18px; height:18px; flex:none}
.wr4p-own .q{color:rgba(230,253,255,.7)}
.wr4p-own .go{color:#00E5FF; font-weight:700; white-space:nowrap}
.wr4p-own a:hover .go, .wr4p-own a:focus-visible .go{color:#FF2BD6}
@media (min-width:1260px){.wr4p-own{position:fixed; top:16px; right:20px; margin:0; max-width:none; pointer-events:none}}
</style>`;
const GET_YOUR_OWN_LINK = `<div class="wr4p-own"><a href="/"><img src="/favicon.svg" alt="" width="18" height="18"><span class="q">Not you?</span> <span class="go">Get your own &rarr;</span></a></div>`;

// The link's <div> is the first body content, so it goes after the template's head-type
// tags (title, link, style), which would otherwise be parsed into <body>: right after its
// first </style>, or at the start when there's none.
function addGetYourOwn(html) {
  const end = html.search(/<\/style>/i);
  const at = end === -1 ? 0 : end + '</style>'.length;
  return `${GET_YOUR_OWN_HEAD}\n${html.slice(0, at)}\n${GET_YOUR_OWN_LINK}${html.slice(at)}`;
}

// Removes ?theme= from the address bar once the page is showing, so a shared or reloaded
// link (the homepage ticker adds one) gets a random theme like any other view. Other
// params and the hash stay. It's a nonce'd script: the page CSP blocks any other kind.
function stripThemeParamScript(nonce) {
  return `<script nonce="${nonce}">(function(){try{var u=new URL(location.href);if(!u.searchParams.has('theme'))return;u.searchParams.delete('theme');history.replaceState(history.state,'',u.pathname+u.search+u.hash)}catch(e){}})();</script>`;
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
  html = addGetYourOwn(html);
  html = `${stripThemeParamScript(nonce)}\n${html}`;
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
