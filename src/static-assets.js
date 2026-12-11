// Cache-busting for the static site (homepage, dashboard and everything under public/).
//
// The HTML pages are served with their local asset URLs rewritten to carry a content hash
// (/styles.css -> /styles.css?v=1a2b3c4d5e), the same idea as Laravel's mix()/@vite
// manifest. A deploy that changes a file changes its URL, so no browser or proxy cache can
// pair new HTML with an old stylesheet or script. Versioned URLs are cached for a year;
// HTML and unversioned requests must revalidate on every use (Cache-Control: no-cache).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const NO_CACHE = 'no-cache';
const IMMUTABLE = 'public, max-age=31536000, immutable';

// Files only change on deploy, which restarts the process, so hashes and rendered pages
// are computed once and kept for the life of the process.
const hashCache = new Map();
const pageCache = new Map();

function resolvePublic(urlPath) {
  const file = path.join(PUBLIC_DIR, urlPath);
  return file.startsWith(PUBLIC_DIR + path.sep) ? file : null;
}

function hashOf(file) {
  if (!hashCache.has(file)) {
    let hash = null;
    try {
      hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 10);
    } catch {
      // Missing file: leave its URL alone.
    }
    hashCache.set(file, hash);
  }
  return hashCache.get(file);
}

// Adds ?v=<hash> to every root-relative href/src that names a file in public/.
function versionAssetUrls(html) {
  return html.replace(/\b(href|src)="(\/[^"?#]*\.[a-z0-9]+)"/gi, (match, attr, urlPath) => {
    const file = resolvePublic(urlPath);
    if (!file || file.endsWith('.html')) return match;
    const hash = hashOf(file);
    return hash ? `${attr}="${urlPath}?v=${hash}"` : match;
  });
}

// Sends a public/ HTML page with versioned asset URLs and a must-revalidate policy.
// res.send adds an ETag, so revalidations of an unchanged page are cheap 304s.
function sendPage(res, name) {
  if (!pageCache.has(name)) {
    pageCache.set(name, versionAssetUrls(fs.readFileSync(path.join(PUBLIC_DIR, name), 'utf8')));
  }
  res.set('Cache-Control', NO_CACHE);
  res.type('html').send(pageCache.get(name));
}

// express.static for public/: long-lived caching only when the URL's ?v matches the
// file's current hash, so a stale or made-up version can't pin a file in caches.
function staticAssets() {
  return express.static(PUBLIC_DIR, {
    index: false,
    setHeaders(res, file) {
      const v = res.req && res.req.query && res.req.query.v;
      res.set('Cache-Control', typeof v === 'string' && v === hashOf(file) ? IMMUTABLE : NO_CACHE);
    },
  });
}

module.exports = { sendPage, staticAssets, versionAssetUrls };
