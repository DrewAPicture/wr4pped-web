const { validateBlob } = require('./blob-schema');

const GITHUB_AUTHORIZE_URL = 'https://github.com/login/oauth/authorize';
const GITHUB_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const GITHUB_API_URL = 'https://api.github.com';

function buildAuthorizeUrl(state) {
  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID,
    redirect_uri: process.env.GITHUB_CALLBACK_URL,
    state,
  });
  return `${GITHUB_AUTHORIZE_URL}?${params.toString()}`;
}

async function exchangeCodeForToken(code) {
  const res = await fetch(GITHUB_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      client_id: process.env.GITHUB_CLIENT_ID,
      client_secret: process.env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: process.env.GITHUB_CALLBACK_URL,
    }),
  });
  const body = await res.json();
  if (!body.access_token) {
    throw new Error(`GitHub token exchange failed: ${body.error_description || JSON.stringify(body)}`);
  }
  return body.access_token;
}

async function fetchGithubUser(accessToken) {
  const res = await fetch(`${GITHUB_API_URL}/user`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`Failed to fetch GitHub user profile (${res.status})`);
  return res.json();
}

function extractGistId(input) {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/gist\.github\.com\/[^/]+\/([a-f0-9]+)/i);
  if (urlMatch) return urlMatch[1];
  const idMatch = trimmed.match(/^[a-f0-9]{20,}$/i);
  if (idMatch) return trimmed;
  throw new Error('Could not parse a gist ID from that input');
}

// Bounds each unauthenticated GitHub API call so a slow or hung GitHub can't hold a request
// (or, in POST /api/wraps, a DB connection) open indefinitely.
const GITHUB_API_TIMEOUT_MS = 10000;

async function fetchGist(gistId) {
  const res = await fetch(`${GITHUB_API_URL}/gists/${gistId}`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS),
  });
  if (res.status === 404) {
    const err = new Error('Gist not found (it must be public)');
    err.notFound = true;
    throw err;
  }
  if (!res.ok) throw new Error(`Failed to fetch gist (${res.status})`);
  return res.json();
}

// Public profile lookup by login (unauthenticated). Returns null when no such user exists.
async function fetchGithubUserByLogin(login) {
  const res = await fetch(`${GITHUB_API_URL}/users/${encodeURIComponent(login)}`, {
    headers: { Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Failed to look up GitHub user (${res.status})`);
  return res.json();
}

function extractJsonFile(gist) {
  // Only a .json file is accepted, so a gist can't publish arbitrary text.
  const jsonFiles = Object.values(gist.files || {}).filter((f) =>
    f.filename.toLowerCase().endsWith('.json')
  );
  if (jsonFiles.length === 0) throw new Error('Gist has no .json file. Name the gist file something like wrapped.json');
  if (jsonFiles.length > 1) throw new Error('Gist must contain exactly one .json file');
  const [jsonFile] = jsonFiles;
  // The gists API truncates large files; a truncated file isn't the real data.
  if (jsonFile.truncated) throw new Error(`Gist file "${jsonFile.filename}" is too large`);
  try {
    return JSON.parse(jsonFile.content);
  } catch {
    throw new Error(`Gist file "${jsonFile.filename}" is not valid JSON`);
  }
}

// Returns the blob's kind, or throws if the blob doesn't match that kind's schema.
function validateWrappedBlob(blob) {
  if (!blob || typeof blob !== 'object' || Array.isArray(blob)) {
    throw new Error('Gist JSON must be an object');
  }
  const kind = blob.kind || 'github';
  if (typeof kind !== 'string') throw new Error('Gist JSON "kind" must be a string');
  validateBlob(kind, blob);
  return kind;
}

// Short path segment identifying a kind in the /<login>/<kindCode>/<year> route scheme.
// A future kind adds its own entry here rather than reusing or renaming an existing one.
const KIND_CODES = { github: 'gh' };

function kindCodeFor(kind) {
  const code = KIND_CODES[kind];
  if (!code) throw new Error(`No route code configured for kind "${kind}"`);
  return code;
}

module.exports = {
  buildAuthorizeUrl,
  exchangeCodeForToken,
  fetchGithubUser,
  extractGistId,
  fetchGist,
  fetchGithubUserByLogin,
  extractJsonFile,
  validateWrappedBlob,
  kindCodeFor,
  KIND_CODES,
};
