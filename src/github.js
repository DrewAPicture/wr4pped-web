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
  // A path segment counts as the id only if all of it is hex (up to "/", "?", "#", "." or the
  // end), so ".../<id>/archive/..." or ".../<id>/raw/..." never yields a fragment like "a".
  const urlMatch = trimmed.match(/gist\.github\.com\/[^/?#]+\/([a-f0-9]+)(?=[/?#.]|$)/i);
  if (urlMatch) return urlMatch[1];
  // The gist's html_url (what `gh gist create` prints) has no username: gist.github.com/<id>,
  // possibly followed by a path such as /raw/... .
  const bareUrlMatch = trimmed.match(/gist\.github\.com\/([a-f0-9]{20,})(?=[/?#.]|$)/i);
  if (bareUrlMatch) return bareUrlMatch[1];
  const idMatch = trimmed.match(/^[a-f0-9]{20,}$/i);
  if (idMatch) return trimmed;
  throw new Error('Could not parse a gist ID from that input');
}

// Bounds each GitHub API gist fetch so a slow or hung GitHub can't hold a request open
// indefinitely.
const GITHUB_API_TIMEOUT_MS = 10000;

// Gist fetches authenticate as the OAuth app (HTTP Basic, client_id:client_secret), which
// GitHub allows for public data and rates at 5,000 requests/hour per app instead of 60 per
// server IP. It grants no access to anyone's account, so it reads the same gists (public, or
// secret by id) as an unauthenticated request. Without both env vars, fall back to
// unauthenticated and warn once. The header value is never logged or put in an error.
let warnedNoAppCredentials = false;
function gistFetchHeaders() {
  const headers = { Accept: 'application/vnd.github+json' };
  const clientId = process.env.GITHUB_CLIENT_ID;
  const clientSecret = process.env.GITHUB_CLIENT_SECRET;
  if (clientId && clientSecret) {
    headers.Authorization = `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  } else if (!warnedNoAppCredentials) {
    warnedNoAppCredentials = true;
    console.warn(
      'GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET not set: fetching gists unauthenticated (GitHub allows 60 requests/hour per IP).'
    );
  }
  return headers;
}

// Errors thrown here carry only a fixed message and GitHub's status code, never GitHub's
// response body or the request headers, so nothing derived from the credentials can reach a
// client or a log.
async function fetchGist(gistId) {
  let res;
  try {
    res = await fetch(`${GITHUB_API_URL}/gists/${gistId}`, {
      headers: gistFetchHeaders(),
      signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS),
    });
  } catch (cause) {
    // Timeouts and network failures get a fixed, user-facing message (the dashboard shows
    // it as-is) rather than the runtime's "The operation was aborted due to timeout".
    const timedOut = cause && (cause.name === 'TimeoutError' || cause.name === 'AbortError');
    throw new Error(timedOut ? 'GitHub took too long to respond; try again shortly.' : "Couldn't reach GitHub; try again shortly.");
  }
  if (res.status === 404) {
    const err = new Error('Gist not found. Check the gist URL or ID.');
    err.notFound = true;
    throw err;
  }
  if (res.status === 401) {
    // With app credentials set, 401 means GitHub rejected them: an operator misconfiguration
    // that fails every gist fetch, so say so plainly in the log.
    console.error('GitHub rejected the gist fetch with 401: check GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET.');
  }
  if (!res.ok) throw new Error(`Failed to fetch gist (${res.status})`);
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

// A GitHub login as it may appear in a /<login>/<kindCode>/<year> URL: letters, digits and
// hyphens, plus "_" for Enterprise Managed User logins (handle_shortcode). Up to 64
// characters, the blob schema's MAX_LOGIN, since EMU logins can exceed the classic 39.
const GITHUB_LOGIN_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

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
  KIND_CODES,
  GITHUB_LOGIN_RE,
};
