# wr4pped.dev

Hosts and renders publicly-accessible, wr4pped-style yearly recap dashboards.

There are two ways to publish:

**Manual, from a browser:**

1. Generate a data blob with a [wr4pped](https://github.com/DrewAPicture/wr4pped) Claude Code skill (e.g. `/wr4pped:github`).
2. Paste that JSON into a **public** GitHub Gist as a single file whose name ends in `.json` (for example `wrapped.json`). GitHub names a file left unnamed `gistfile1.txt`, which can't be published.
3. Log in to wr4pped.dev with GitHub.
4. Paste the gist URL/ID into the dashboard's publish form.
5. Get back a public link (`/w/<id>`, where `<id>` is 8 random characters) anyone can open — no login required.

**From the `publish` skill, without leaving Claude Code:**

1. The skill asks wr4pped.dev for a challenge, proves you own your GitHub account by putting that challenge in a short-lived **secret** gist, and gets back a single-use publish code.
2. It sends the data blob straight to `POST /api/wraps` with that code — no data gist, no browser step, no wr4pped login.
3. You get back a `/w/<id>` link. Republishing the same kind and year keeps the same link.

The `unpublish` skill takes a wrap down the same way: it proves your account with an unpublish challenge, then asks `POST /api/wraps/unpublish` to delete that kind and year. The link stops working at once, and publishing that year again later gives it a new link.

The dashboard flow supports only public gists. Gists are fetched with the OAuth app's own credentials (see [GitHub API rate limits](#github-api-rate-limits)), which allow public data reads only (public gists, and secret gists by id), never with a user's token: GitHub login there only identifies who's publishing (for the per-account dashboard and unpublishing), not what can be fetched. No GitHub access token is ever requested or stored by either flow. Wraps published through `POST /api/wraps` aren't listed on the dashboard; the `unpublish` skill removes them.

## Publishing and unpublishing from the skill (API)

All endpoints are unauthenticated JSON. Returned URLs are built from `PUBLIC_BASE_URL` (bare paths when it's unset).

1. `POST /api/wraps/challenge` — body `{ "action": "publish" | "unpublish" }` →
   `{ "challenge", "secret", "action", "verifyFile": "wr4pped-verify.txt", "verifyContent": "wr4pped-verify:<action>:<challenge>", "expiresIn": 600 }`.
   The server stores the challenge, its action, a SHA-256 hash of the secret (never the secret itself) and an expiry 10 minutes out. The action decides which endpoint the resulting code works on: a publish code can't unpublish, and an unpublish code can't publish.
2. The client creates a **secret** gist (`gh gist create`, without `--public`) containing exactly one file, `wr4pped-verify.txt`, whose content is `verifyContent` (a trailing newline is fine).
3. `POST /api/wraps/verify` — body `{ "challenge", "secret", "gistId" }` (`gistId` may be a gist ID or URL) →
   `{ "code", "action", "login", "expiresIn": 300 }`.
   The server checks the challenge is pending, unexpired and that the secret matches; spends one of the challenge's 5 verify attempts; fetches the gist from the GitHub API (10-second timeout); requires `wr4pped-verify.txt` whose trimmed content equals `wr4pped-verify:<action>:<challenge>`; then records the gist owner's numeric GitHub id and login and issues a code for the challenge's action (stored hashed) bound to them. A challenge verifies once: a second verify fails. A failed check (gist missing, wrong content, GitHub unavailable) leaves the challenge pending, so the client can fix the gist and retry, up to 5 verify attempts in all; after that, or once it expires, verify returns `invalid_challenge` and the client must request a new challenge. A wrong or malformed secret doesn't spend an attempt.
4. Then one of:
   - **Publish:** `POST /api/wraps` — body `{ "code", "blob": { ...wr4pped github blob... } }` with a publish code (body limit 1 MB) →
     `{ "url": "<base>/w/<id>", "importedAt": "<ISO time>", "updated": true|false }`.
     The blob must pass schema validation, be of kind `github`, and its `login` must equal the verified owner's login (case-insensitive). Wraps are keyed on (kind, GitHub account id, year): republishing the same year updates the wrap and keeps its `/w/<id>` URL. The ticker shows the owner's current GitHub login, refreshed for all of the account's years on each publish. The publish code is consumed only when the publish succeeds; it still expires 5 minutes after verification.
   - **Unpublish:** `POST /api/wraps/unpublish` — body `{ "code", "kind": "github", "year": 2025 }` with an unpublish code →
     `{ "unpublished": true, "kind", "year", "url": "<base>/w/<id>" }`, where `url` is the link that no longer works.
     The wrap of that kind and year owned by the verified GitHub account id (so it works after a rename) is deleted outright, payload included: `/w/<id>` and its `og.png` 404 from then on, it drops out of `GET /api/wraps/recent`, and its cached preview images are removed. Publishing that kind and year again later gets a new `/w/<id>`. The code is consumed even when there's nothing to delete (`404 not_published`). Social sites and CDNs may keep showing an already-fetched preview image for up to a day (`og.png` is served with `max-age=86400`).
5. The client deletes the verification gist afterwards (`gh api -X DELETE gists/<id>`), whether the call succeeded or not.

`GET /api/wraps/recent` — public; powers the homepage ticker: `{ "wraps": [{ "kind", "login", "year", "theme", "url", "importedAt" }] }`. `theme` is picked at random per entry and `url` pins it with `?theme=`.

**Wrap URLs.** Every published wrap, from either flow, is served at `/w/<id>` through the same renderer, escaping and Content-Security-Policy. The ID is 8 characters from `23456789bcdfghjkmnpqrstvwxyz` (no `0`/`o`, `1`/`l`/`i` look-alikes and no vowels, so IDs can't spell words), drawn at random when a wrap is first published, so the URL never carries the publisher's login. A new ID is checked against both wrap tables (`src/wrap-id.js`), and a collision at insert retries with a fresh ID.

Errors use `{ "error": { "code": "...", "message": "..." } }`:

| Status | Code | When |
|---|---|---|
| 400 | `invalid_request` | missing or unknown `action`, missing or unparseable `gistId`, an unknown `kind` or a `year` that isn't four digits (unpublish), or a malformed JSON body |
| 400 | `invalid_challenge` | challenge unknown, expired, already verified or out of verify attempts (5 per challenge), or wrong secret (deliberately not distinguished) |
| 401 | `invalid_code` | code unknown, expired, already used, or issued for the other action |
| 403 | `owner_mismatch` | the blob's `login` isn't the verified gist owner |
| 404 | `gist_not_found` | GitHub says the gist doesn't exist |
| 404 | `not_published` | unpublish: the verified account has no wrap of that kind and year |
| 409 | `conflict` | two publishes or unpublishes of the same wrap collided; retry (the code is not consumed) |
| 413 | `payload_too_large` | body over 1 MB |
| 422 | `verification_failed` | the gist lacks `wr4pped-verify.txt` with the expected content |
| 422 | `invalid_schema` | the blob fails validation, isn't kind `github`, or has no four-digit `year` |
| 429 | `rate_limited` | too many requests from this IP; honor `Retry-After` |
| 502 | `github_unavailable` | GitHub couldn't be reached, timed out or refused (e.g. its own rate limit); retry later. The message is fixed text: GitHub's response is never passed through |
| 500 | `internal_error` | anything else |

Per-IP rate limits (in memory, per process, fixed 10-minute windows): 10 challenges, 20 verifies, 30 publishes and 30 unpublishes. Limits key on Express's `req.ip` (IPv6 clients share one bucket per /64); see `TRUST_PROXY` below. Each challenge also allows at most 5 verify attempts that reach GitHub, counted in the database with an atomic increment before the fetch, so it holds across processes.

### GitHub API rate limits

Gist fetches (`POST /api/wraps/verify` and the dashboard's `POST /api/publish`) authenticate as the OAuth app with HTTP Basic auth (`GITHUB_CLIENT_ID:GITHUB_CLIENT_SECRET`). GitHub [allows OAuth app credentials for public data](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) and rates them at 5,000 requests/hour per app, instead of 60/hour per server IP unauthenticated. They give no access to any user's account, so they read exactly what an unauthenticated request can: public gists, and secret gists by id. If either variable is missing, fetches fall back to unauthenticated and the server logs a one-time warning. The credentials are never logged or returned; errors from a failed fetch carry only GitHub's status code.

### Threat model

- **The challenge is server-issued and bound to a secret.** Only the client that requested a challenge holds its secret, and the server stores only the secret's hash and compares it in constant time. Copying someone's challenge into your own gist, or finding theirs, gets you nothing without the secret.
- **Gist ownership proves account ownership.** Only the owner of a GitHub account can create a gist under it, so a gist containing your challenge, owned by account X, proves you control X. The server records X's numeric id and login from GitHub's API response, never from the client.
- **The verification gist is secret and short-lived.** It's created unlisted, holds nothing but the challenge, and the client deletes it once done.
- **Codes are single use and short-lived.** Challenges expire after 10 minutes and verify once; codes expire 5 minutes after verification and are used once. Each state change is a single conditional `UPDATE` (status and expiry checked in SQL), so concurrent requests can't reuse one. Secrets and codes are 256-bit random values and only their hashes are stored. They may appear in an agent transcript; their short lifetime and single use bound the exposure.
- **Codes are scoped to one action.** The action is fixed when the challenge is issued and written into the gist's content, so the gist says what it authorizes, and each endpoint only accepts codes of its own action.
- **You can only publish or unpublish as yourself.** A publish code can only publish a blob whose `login` is the verified owner's login, stored under that account's id; an unpublish code can only delete that account's own wraps.
- **Not covered:** someone who already controls your GitHub account (or your machine while a code is live) can publish or unpublish as you, and the in-memory rate limits don't coordinate across processes.

## Environment variables

**On Node.js Hosting** (production and preview), set these yourself in the hosting UI (never commit a `.env` file):

| Var | Purpose |
|---|---|
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID. Also used, with the secret, to authenticate gist fetches (see [GitHub API rate limits](#github-api-rate-limits)) |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret. Without it (or the ID), gist fetches are unauthenticated: 60 requests/hour per IP |
| `GITHUB_CALLBACK_URL` | e.g. `https://wr4pped.dev/auth/github/callback` |
| `SESSION_SECRET` | random string used to sign session JWTs (`openssl rand -hex 32`) |
| `PUBLIC_BASE_URL` | e.g. `https://wr4pped.dev` — used to build absolute URLs returned by the `/api/wraps*` endpoints. Set it in production: without it those URLs are relative paths |
| `OG_CACHE_DIR` | optional. Where social preview images (`/w/<id>/og.png`) are cached; defaults to `wr4pped-og` in the OS temp directory. Losing it (e.g. on a redeploy) is fine: images are made again on their next request |
| `TRUST_PROXY` | optional. Express's [`trust proxy`](https://expressjs.com/en/guide/behind-proxies.html) setting, e.g. `1` for one reverse proxy in front of the app. When unset (the default), `X-Forwarded-For` is ignored and `req.ip` is the connecting address, so behind a proxy every client shares one rate-limit bucket. Set it only to match the proxies actually in front of the app: trusting more hops than exist lets clients pick their own IP by sending `X-Forwarded-For` |

Do **not** set `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, or `PORT` yourself on the platform — enabling the managed MySQL add-on makes the platform inject the five `DB_*` values automatically, and it injects `PORT` on every app regardless. Setting any of these manually in the hosting UI would override (and likely break) what the platform provides.

**Locally**, none of this is automatic — see [Local development](#local-development) below for what you need to set yourself.

### GitHub OAuth App setup

Create an OAuth App at https://github.com/settings/developers with:

- **Homepage URL**: `https://wr4pped.dev`
- **Authorization callback URL**: must match `GITHUB_CALLBACK_URL` exactly (e.g. `https://wr4pped.dev/auth/github/callback`)

No scopes are requested — login is for identity only (GitHub login/avatar). Gists are fetched with the app's own client credentials, which need no scopes and allow public data reads only (public gists, and secret gists by id).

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

## Data blob format

`src/blob-schema.js` validates the `github` blob on publish and again on every page view. The blob carries no free text: instants are Unix seconds (`generatedAt`, `firstCommitAt`, `lastCommitAt`), shown in the blob's IANA `timeZone`, so first and last commit times read as the author's local time for every viewer; calendar days are indexes into the year (0 = Jan 1); `calendar` is one count per day and `weekdayCounts` seven counts from Sunday; badges are enum IDs (`night-owl`, `glutton-for-punishment`, ...). The only strings are the login, the time zone, badge IDs and language names, each checked against a strict format, and unknown fields may not hold text.

Each template starts with `wr4ppedNormalize()`, which expands the blob into the field shape the theme code reads, using hardcoded labels and methodology notes. The canonical copy is `scripts/wr4pped-normalize.js`; after editing it, run `node scripts/sync-normalize.js` to update every template, and copy the templates to the wr4pped skill (`skills/github/references/templates/`) so both stay identical.

## Themes and social previews

Every view of `/w/<id>` renders in a theme picked at random from `templates/<kind>/`; `?theme=<name>` pins one (an unknown name falls back to random). Nothing about the theme is stored. The homepage ticker picks a theme per entry and links to it with `?theme=`.

Each page starts with og:/twitter: meta tags. `og:image` is `/w/<id>/og.png?v=<data hash>`: a 1200x630 PNG built from the wrap's data by `src/og-image.js` (satori lays it out, resvg rasterizes it, JetBrains Mono from `assets/fonts/`, OFL). It's rendered on the first request and cached on disk under the wrap ID and data hash, so a republish gets a new image and a new URL. Absolute URLs in the tags use `PUBLIC_BASE_URL`, or the request's host when it's unset.

## Adding a new wr4pped skill's theme set

Each published page is tagged with a `kind` (the gist blob's `kind` field, defaulting to `"github"`). Templates live under `templates/<kind>/*.html`. To support a new skill's output:

1. Add `templates/<newkind>/*.html` theme files (each with a `<script id="wrapped-data">__DATA__</script>` placeholder, matching the skill's existing Artifact-publishing template convention).
2. Add a schema for that kind to `src/blob-schema.js`. Publishing and rendering both reject blobs that don't match it. Because templates write blob values into the page with `innerHTML`, keep the blob free of text: use numbers, timestamps and enum IDs, map them to labels in the template, and give any string that must remain a strict format with no markup characters.
3. Keep templates free of inline event handlers (`onclick=` and so on) and outside scripts or images: `/w/` pages are served with a nonce-based Content-Security-Policy that blocks them.
4. If it's meant to support the skill-driven `/api/wraps` publish flow, add a `<newkind>_wrap_data` table (mirroring `github_wrap_data`), accept the kind in `POST /api/wraps`, and look its payload up in `src/routes/public.js`'s `/w/<id>` handler. Those pages get the same CSP.

The dashboard's paste-a-gist flow and the recent-wraps ticker are already kind-agnostic and need no changes.

## Deploying

`.github/workflows/deploy.yml` deploys the `prod` branch to Node.js Hosting through the [GoDaddy Hosting API](https://developer.godaddy.com/en/docs/api-users/hosting/workflows/deploy-nodejs-app). It does what the hosting panel's two buttons do: it uploads a zip of `prod` to the app's preview (`scripts/deploy-godaddy.sh`), then publishes preview to live.

Setup, once:

1. Disconnect the app from GitHub in the hosting panel. The platform refuses ZIP uploads while an app is Git-synced, and this workflow deploys by ZIP upload.
2. Create a [Personal Access Token](https://developer.godaddy.com/personal-access-token) with the scopes `hosting.application:read`, `hosting.source:read`, `hosting.source:write` and `hosting.deployment:execute`. Without `hosting.source:read` the upload goes through but checking on it fails with a 401. Tokens last at most a year, so note when it expires.
3. Create the environment `production` (Settings → Environments). Under "Deployment branches and tags", choose "Selected branches and tags" and add `main` and `prod`, so workflow runs from any other branch can't read the token. Add the token there as the environment secret `GODADDY_PAT`. Never paste it anywhere else.
4. If the account has more than one Node.js app, set the repository variable `GODADDY_APP_ID` to this app's id. With a single app the workflow finds it.

To deploy by hand, run **Deploy** from the Actions tab. Run it with mode `preview` to upload `prod` to preview only, check the preview, then run it again with mode `publish-preview`, which publishes what is already in preview without uploading again, so the build you checked is the one that goes live, as long as nothing else (another `preview` run or an automatic release deploy) has uploaded to preview in between. Mode `preview-and-publish` does both in one run.

To deploy every release automatically, set the repository variable `GODADDY_AUTO_DEPLOY` to `true`. Every push to `prod`, which happens only when a release PR merges, then runs the deploy, publish included.

You can still update the app by hand in the hosting UI with a zip upload. Reconnecting Git sync stops this workflow from uploading until it's disconnected again.
