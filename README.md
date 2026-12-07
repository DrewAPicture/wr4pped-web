# wr4pped.dev

Hosts and renders publicly-accessible, wr4pped-style yearly recap dashboards.

Flow:

1. Generate a data blob with a [wr4pped](https://github.com/ajaynes-godaddy/wr4pped) Claude Code skill (e.g. `/wr4pped:github`).
2. Paste that JSON into a **public** GitHub Gist.
3. Log in to wr4pped.dev with GitHub.
4. Paste the gist URL/ID into the dashboard's publish form.
5. Get back a public link (`/w/<slug>`) anyone can open — no login required.

Only public gists are supported — the gist is fetched unauthenticated, so GitHub login only identifies who's publishing (for the per-account dashboard and unpublish), not what they can fetch. No GitHub access token is ever requested or stored.

## Environment variables

Set these in the Node.js Hosting UI (never commit a `.env` file):

| Var | Purpose |
|---|---|
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret |
| `GITHUB_CALLBACK_URL` | e.g. `https://wr4pped.dev/auth/github/callback` |
| `SESSION_SECRET` | random string used to sign session JWTs |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | injected automatically by the platform's managed MySQL |
| `PORT` | injected automatically by the platform |

### GitHub OAuth App setup

Create an OAuth App at https://github.com/settings/developers with:

- **Homepage URL**: `https://wr4pped.dev`
- **Authorization callback URL**: must match `GITHUB_CALLBACK_URL` exactly (e.g. `https://wr4pped.dev/auth/github/callback`)

No scopes are requested — login is for identity only (GitHub login/avatar), since gists are fetched unauthenticated.

## Local development

Requires a reachable MySQL instance (or use the GoDaddy Node.js Hosting preview environment, which provides one automatically).

```bash
npm install
# set DB_*, GITHUB_*, SESSION_SECRET, PORT in your shell or a local .env loader
npm run build
npm run start
```

Use a separate GitHub OAuth App (or the same one with an added callback URL) pointed at `http://localhost:3000/auth/github/callback` for local testing.

## Adding a new wr4pped skill's theme set

Each published page is tagged with a `kind` (the gist blob's `kind` field, defaulting to `"github"`). Templates live under `templates/<kind>/*.html`. To support a new skill's output:

1. Add `templates/<newkind>/*.html` theme files (each with a `<script id="wrapped-data">__DATA__</script>` placeholder, matching the skill's existing Artifact-publishing template convention).
2. Update `src/github.js`'s `validateWrappedBlob` to validate that kind's required fields.

No other code changes are needed — theme selection and rendering are already kind-agnostic.

## Deploying

Update the app in Node.js Hosting using Git sync or a zip upload in the hosting UI.
