# AGENTS.md

Agent-facing context for `wr4pped-web` — the app behind wr4pped.dev.

## What this is

Hosts and renders publicly-accessible, wr4pped-style yearly recap dashboards. Users generate a JSON data blob with a [wr4pped](https://github.com/DrewAPicture/wr4pped) Claude Code skill, paste it into a public GitHub Gist, log in to wr4pped.dev with GitHub, and publish it via the dashboard. Publishing produces a public `/w/<slug>` link rendered server-side by substituting the gist's JSON into a theme template picked at random on every view (`?theme=<name>` pins one) — no login needed to view it. Each page also carries og:/twitter: tags pointing at `/w/<slug>/og.png`, a branded preview image generated on first request and cached on disk (`src/og-image.js`).

See `README.md` for the full flow, environment variables, and local dev setup.

## Stack

Plain Express (no frontend framework), MySQL via `mysql2` (GoDaddy Node.js Hosting managed MySQL in production), GitHub OAuth for identity only (no scopes requested — gists are fetched with the OAuth app's client credentials, for public data reads only (public gists, and secret gists by id); no user scopes).

## Branches

- `main` — default branch, protected: changes land via PR with review.
- `prod` — protected against force-push/deletion; advances only via a release PR's merge. This is "what's actually released," and is read as the source of truth for the current version (not `main`'s `package.json`, which goes stale between releases).

## Releasing

Use the `generate-release` skill (`.claude/skills/generate-release/SKILL.md`) to cut a release: it reads the current version from `prod`, bumps it, branches `release/x.x.y` off `main`'s latest, and opens the release PR against `prod`. Merging that PR triggers `.github/workflows/release-finalize.yml`, which tags the release and creates the GitHub release; the merge also runs `.github/workflows/deploy.yml`, which deploys it to live when the `GODADDY_AUTO_DEPLOY` repository variable is `true` — do not merge a release PR yourself unless you mean to ship it.

## Deploying

`.github/workflows/deploy.yml` uploads `prod` to Node.js Hosting's preview and publishes it to live through the GoDaddy Hosting API (`scripts/deploy-godaddy.sh`, needs the `GODADDY_PAT` secret in the `production` environment). It deploys by ZIP upload, which the platform refuses while the app is connected to GitHub, so Git sync must stay disconnected in the hosting panel. Run it by hand from the Actions tab, or set the `GODADDY_AUTO_DEPLOY` repository variable to `true` to deploy on every push to `prod`. See README "Deploying". Never put the token anywhere but that environment secret.
