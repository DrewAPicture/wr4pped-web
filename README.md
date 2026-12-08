# wr4pped.dev

Hosts and renders publicly-accessible, wr4pped-style yearly recap dashboards.

Flow:

1. Generate a data blob with a [wr4pped](https://github.com/DrewAPicture/wr4pped) Claude Code skill (e.g. `/wr4pped:github`).
2. Paste that JSON into a **public** GitHub Gist as a single file whose name ends in `.json` (for example `wrapped.json`). GitHub names a file left unnamed `gistfile1.txt`, which can't be published.
3. Log in to wr4pped.dev with GitHub.
4. Paste the gist URL/ID into the dashboard's publish form.
5. Get back a public link (`/w/<slug>`) anyone can open — no login required.

Only public gists are supported — the gist is fetched unauthenticated, so GitHub login only identifies who's publishing (for the per-account dashboard and unpublish), not what they can fetch. No GitHub access token is ever requested or stored.

## Environment variables

**On Node.js Hosting** (production and preview), set these yourself in the hosting UI (never commit a `.env` file):

| Var | Purpose |
|---|---|
| `GITHUB_CLIENT_ID` | GitHub OAuth App client ID |
| `GITHUB_CLIENT_SECRET` | GitHub OAuth App client secret |
| `GITHUB_CALLBACK_URL` | e.g. `https://wr4pped.dev/auth/github/callback` |
| `SESSION_SECRET` | random string used to sign session JWTs (`openssl rand -hex 32`) |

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

## Data blob versions

The `github` kind accepts two blob formats; `src/blob-schema.js` validates both.

- **v2** (`"schemaVersion": 2`, what the skill writes): no free text. Instants are Unix seconds (`generatedAt`, `firstCommitAt`, `lastCommitAt`), shown in the blob's IANA `timeZone`, so first and last commit times read as the author's local time for every viewer (v1 pages show them in the viewer's zone); `generatedAt` is required and sets the generation date; `approximateCommits: true` adds a fixed note that commit stats are estimates; calendar days are indexes into the year (0 = Jan 1); `calendar` is one count per day and `weekdayCounts` seven counts from Sunday; badges are enum IDs (`night-owl`, `glutton-for-punishment`, ...). The only strings are the login, the time zone, badge IDs and language names, each checked against a strict format, and unknown fields may not hold text.
- **v1** (no `schemaVersion`): the original shape with dates, labels and methodology notes as strings. Still accepted, with the string rules below, so existing gists and pages keep working.

Templates read the v1 shape. Each one starts with `wr4ppedNormalize()`, which turns a v2 blob into that shape using hardcoded labels and methodology notes, so nothing from a v2 blob is written into a page as text. The canonical copy is `scripts/wr4pped-normalize.js`; after editing it, run `node scripts/sync-normalize.js` to update every template, and copy the templates to the wr4pped skill (`skills/github/references/templates/`) so both stay identical.

## Adding a new wr4pped skill's theme set

Each published page is tagged with a `kind` (the gist blob's `kind` field, defaulting to `"github"`). Templates live under `templates/<kind>/*.html`. To support a new skill's output:

1. Add `templates/<newkind>/*.html` theme files (each with a `<script id="wrapped-data">__DATA__</script>` placeholder, matching the skill's existing Artifact-publishing template convention).
2. Add a schema for that kind to `src/blob-schema.js`. Publishing and rendering both reject blobs that don't match it. Because templates write blob values into the page with `innerHTML`, strings may not contain `<` or `>` (except fields a template only writes as text, listed in the schema's header comment), and any value a template puts inside an HTML attribute must also be free of quotes and `&`.
3. Keep templates free of inline event handlers (`onclick=` and so on) and outside scripts or images: `/w/` pages are served with a nonce-based Content-Security-Policy that blocks them.

No other code changes are needed — theme selection and rendering are already kind-agnostic.

## Deploying

Update the app in Node.js Hosting using Git sync or a zip upload in the hosting UI.
