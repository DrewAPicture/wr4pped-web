const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const TEMPLATES_DIR = path.join(__dirname, '..', 'templates');

// Kinds and themes become path segments, so only allow plain slug-like names.
const NAME_RE = /^[a-z0-9][a-z0-9-]*$/;

function isSafeName(name) {
  return typeof name === 'string' && NAME_RE.test(name);
}

function listKinds() {
  return fs
    .readdirSync(TEMPLATES_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory() && isSafeName(d.name))
    .map((d) => d.name);
}

function assertKnownKind(kind) {
  if (!isSafeName(kind) || !listKinds().includes(kind)) {
    throw new Error(`Unsupported wr4pped kind "${String(kind).slice(0, 40)}"`);
  }
}

function themesForKind(kind) {
  assertKnownKind(kind);
  return fs
    .readdirSync(path.join(TEMPLATES_DIR, kind))
    .filter((f) => f.endsWith('.html'))
    .map((f) => f.replace(/\.html$/, ''))
    .filter(isSafeName);
}

// The theme to render a wrap in: the requested one when it's a real theme of this kind
// (from ?theme=), otherwise a fresh random pick on every call.
function pickTheme(kind, requested) {
  const themes = themesForKind(kind);
  if (isSafeName(requested) && themes.includes(requested)) return requested;
  return themes[crypto.randomInt(themes.length)];
}

// Returns null for names that could escape the templates directory.
function templatePath(kind, theme) {
  if (!isSafeName(kind) || !isSafeName(theme)) return null;
  return path.join(TEMPLATES_DIR, kind, `${theme}.html`);
}

module.exports = { assertKnownKind, themesForKind, pickTheme, templatePath };
