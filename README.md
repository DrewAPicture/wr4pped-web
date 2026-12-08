# wr4pped.dev

Hosts and renders publicly-accessible, wr4pped-style yearly recap dashboards.

There are two ways to publish:

**Manual, from a browser:**

1. Generate a data blob with a [wr4pped](https://github.com/DrewAPicture/wr4pped) Claude Code skill (e.g. `/wr4pped:github`).
2. Paste that JSON into a **public** GitHub Gist as a single file whose name ends in `.json` (for example `wrapped.json`). GitHub names a file left unnamed `gistfile1.txt`, which can't be published.
3. Log in to wr4pped.dev with GitHub.
4. Paste the gist URL/ID into the dashboard's publish form.
5. Get back a public link (`/w/<slug>`) anyone can open — no login required.

**From the `publish` skill, without leaving Claude Code:**

1. The skill creates/updates a public gist for you and drives a device-code login (open `/device`, enter the code shown in your terminal) instead of the dashboard form. If you aren't logged in yet, Approve sends you through GitHub login and back to `/device` with your code still filled in; click Approve again to finish. (`/auth/github` accepts `?next=` only for `/device` or `/dashboard`; anything else goes to `/dashboard`.)
2. It calls `POST /api/wraps` directly with the resulting token.
3. You get back `/<login>/gh/<year>` — this is the primary link for anything published this way.

Only public gists are supported either way — gists are fetched unauthenticated, so GitHub login only identifies who's publishing (for the per-account dashboard, unpublishing dashboard-published pages, and device-flow approval; wraps published through `POST /api/wraps` can't yet be listed or unpublished from the dashboard), not what they can fetch. No GitHub access token is ever requested or stored; device-flow access tokens are JWTs signed with the same secret as the browser session cookie, but typed separately: a device-flow token is only accepted as an `Authorization: Bearer` token on `POST /api/wraps`, and a browser session cookie is never accepted as a bearer token (nor a device-flow token as a cookie).

## API (skill-facing)

- `POST /api/auth/device/start` — mint a device code: `{}` → `{device_code, user_code, verification_uri, expires_in, interval}`.
- `POST /api/auth/device/poll` — body `{device_code}` → `{status: "pending"|"approved"|"denied"|"expired", access_token?, token_type?, login?}`.
- `POST /api/auth/device/approve` / `POST /api/auth/device/deny` — used by the `/device` page with the browser session cookie; body `{user_code}` → `{ok: true}`, or `404 invalid_user_code` if the code is unknown, expired or already used.
- `POST /api/wraps` — header `Authorization: Bearer <access_token>`, body `{gistId, login, year}` → `{url, importedAt, updated}`. `gistId` may be a gist ID or URL; `login` must be the token owner's own GitHub login (case-insensitive) and match the gist's `login`, and `year` must match the gist's `year`.
- `GET /api/wraps/recent` — public, unauthenticated; powers the homepage ticker. `{wraps: [{login, year, url, importedAt}]}`.

Device codes expire after 15 minutes; an access token is valid for 30 days, is handed out once per approval, and works only as a bearer token for `POST /api/wraps` (it can't be used as a browser session).

Errors use `{"error": {"code": "...", "message": "..."}}`: `400 invalid_request`, `401 unauthorized` (missing, invalid or expired token, or the account no longer exists), `403 forbidden` (publishing for a login that isn't yours, or replacing another account's wrap for a login GitHub says you no longer hold), `404 gist_not_found` (GitHub says the gist doesn't exist or isn't public) / `invalid_device_code` / `invalid_user_code`, `409 conflict` (another publish changed the same wrap at the same moment; retry), `422 invalid_schema` (bad blob, unsupported kind, or login/year mismatch), `502 github_unavailable` (GitHub couldn't be reached or refused the request, e.g. rate limiting; retry later), `500 internal_error`. There is no rate limiting yet.

## Environment variables

**On Node.js Hosting** (production and preview), set these yourself in the hosting UI (never commit a `.env` file):

| Var | Purpose |
|---|---|
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret |
| `GITHUB_CALLBACK_URL` | e.g. `https://wr4pped.dev/auth/github/callback` |
| `SESSION_SECRET` | random string used to sign session JWTs (`openssl rand -hex 32`) |
| `PUBLIC_BASE_URL` | e.g. `https://wr4pped.dev` — used to build absolute URLs returned by the device flow and `/api/wraps*` endpoints. Set it in production: without it those URLs are relative paths |

Do **not** set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, or `PORT` yourself on the platform — enabling the managed MySQL add-on makes the platform inject the five `DB_*` values automatically, and it injects `PORT` on every app regardless. Setting any of these manually in the hosting UI would override (and likely break) what the platform provides.

**Locally**, none of this is automatic — see [Local development](#local-development) below for what you need to set yourself.

### GitHub OAuth App setup

Create an OAuth App at https://github.com/settings/developers with:

- **Homepage URL**: `https://wr4pped.dev`
- **Authorization callback URL**: must match `GITHUB_CALLBACK_URL` exactly (e.g. `https://wr4pped.dev/auth/github/callback`)

No scopes are requested — login is for identity only (GitHub login/avatar), since gists are fetched unauthenticated.

## Local development

Requires a reachable MySQL instance — point `DB_*` at one you run yourself (e.g. `docker run -e MYSQL_ROOT_PASSWORD=devpass -e MYSQL_DATABASE=wr4pped -p 3306:3306 mysql:8`), since the platform's managed MySQL only exists once the app is running on Node.js Hosting.

Set every one of these yourself before starting the app locally — nothing here is automatic outside the platform:

```bash
export DB_HOST=127.0.0.1
export DB_PORT=3306
export DB_NAME=wr4pped
export DB_USER=root
export DB_PASSWORD=devpass
export GITHUB_CLIENT_ID=...
export GITHUB_CLIENT_SECRET=...
export GITHUB_CALLBACK_URL=http://localhost:3000/auth/github/callback
export SESSION_SECRET=$(openssl rand -hex 32)
export PORT=3000

npm install
npm run build
npm run start
```

Use a separate GitHub OAuth App (or the same one with an added callback URL) pointed at `http://localhost:3000/auth/github/callback` for local testing.

## Adding a new wr4pped skill's theme set

Each published page is tagged with a `kind` (the gist blob's `kind` field, defaulting to `"github"`). Templates live under `templates/<kind>/*.html`. To support a new skill's output:

1. Add `templates/<newkind>/*.html` theme files (each with a `<script id="wrapped-data">__DATA__</script>` placeholder, matching the skill's existing Artifact-publishing template convention).
2. Add a schema for that kind to `src/blob-schema.js`. Publishing and rendering both reject blobs that don't match it. Because templates write blob values into the page with `innerHTML`, strings may not contain `<` or `>` (except fields a template only writes as text, listed in the schema's header comment), and any value a template puts inside an HTML attribute must also be free of quotes and `&`.
3. Keep templates free of inline event handlers (`onclick=` and so on) and outside scripts or images: `/w/` pages are served with a nonce-based Content-Security-Policy that blocks them.
4. Add an entry to `src/github.js`'s `KIND_CODES`/`kindCodeFor` for its short route code (e.g. `sp` for a hypothetical `spotify` kind).
5. Add a `<newkind>_wrap_data` table (mirroring `github_wrap_data`) and a route alongside `src/routes/wraps.js`'s handler for its kind code, if it's meant to support the skill-driven `/api/wraps`-style publish flow. Those pages get the same CSP.

The dashboard's older paste-a-gist flow (`/w/<slug>`) and the recent-wraps ticker are already kind-agnostic and need no changes.

## Deploying

Update the app in Node.js Hosting using Git sync or a zip upload in the hosting UI.
