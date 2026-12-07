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

async function fetchGist(gistId) {
  const res = await fetch(`${GITHUB_API_URL}/gists/${gistId}`, {
    headers: { Accept: 'application/vnd.github+json' },
  });
  if (res.status === 404) throw new Error('Gist not found (it must be public)');
  if (!res.ok) throw new Error(`Failed to fetch gist (${res.status})`);
  return res.json();
}

function extractJsonFile(gist) {
  const files = Object.values(gist.files || {});
  if (files.length === 0) throw new Error('Gist has no files');
  const jsonFile = files.find((f) => f.filename.toLowerCase().endsWith('.json')) || files[0];
  try {
    return JSON.parse(jsonFile.content);
  } catch {
    throw new Error(`Gist file "${jsonFile.filename}" is not valid JSON`);
  }
}

function validateWrappedBlob(blob) {
  const kind = blob.kind || 'github';
  if (kind === 'github') {
    if (!blob.login || !blob.year || !blob.totals) {
      throw new Error('Gist JSON does not look like a wr4pped:github data blob (missing login/year/totals)');
    }
  }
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
  extractJsonFile,
  validateWrappedBlob,
  kindCodeFor,
};
