---
name: generate-release
description: Cut a release branch and open the release PR for wr4pped-web — bumps the version, branches off main, and opens a PR against prod. Use when the user asks to cut a release, start a release, or generate a release branch/PR.
argument-hint: "[patch|minor|major]"
---

# Generate Release

Cuts a `release/x.x.y` branch and opens a PR into `prod` (not `main`). Merging that PR is what triggers `.github/workflows/release-finalize.yml`, which tags the release, creates the GitHub release, and deletes the release branch. The same merge advances `prod`, which runs `.github/workflows/deploy.yml` and deploys the release to live when the `GODADDY_AUTO_DEPLOY` repository variable is `true`.

`prod` is the single source of truth for "what version is currently released" — `main`'s `package.json` version is not kept in sync (it only reflects the last version that happened to exist on `main` when a release branch was last cut from it) and must never be read as the current version here.

## Steps

1. **Parse the bump type** from the argument (`patch`, `minor`, or `major`). If missing or invalid, ask the user which one they want — do not guess.

2. **Fetch and check out `prod`**, and read its `package.json` `version` field. This is the current released version — the bump is computed from here, not from `main`'s `package.json`.

   ```bash
   git fetch origin prod main
   git show origin/prod:package.json | node -e "console.log(JSON.parse(require('fs').readFileSync(0,'utf8')).version)"
   ```

3. **Compute the new version** by applying the bump type via semver rules (e.g. `1.0.0` + `patch` → `1.0.1`). Use `npx semver -i <bump>` against the version read in step 2, or compute it directly — do not use `npm version` here, since that mutates the *working tree's* `package.json`, which at this point still reflects `main`, not `prod`.

4. **Create the release branch off `main`'s current tip** (this is what makes the release include everything merged to `main` since the last one):

   ```bash
   git checkout -b "release/<new-version>" origin/main
   ```

5. **Set `package.json`'s `version` field to `<new-version>`** on this branch (edit directly, or `npm version <new-version> --no-git-tag-version --allow-same-version`), then regenerate the lockfile if needed (`npm install --package-lock-only`). Commit:

   ```bash
   git add package.json package-lock.json
   git commit -m "Release <new-version>"
   git push -u origin "release/<new-version>"
   ```

6. **Generate release notes** comparing `prod` to this branch (not `main` to this branch — `prod` is the real baseline). Pass the version read in step 2 as `previous_tag_name` — without it, `generate-notes` has no baseline to diff against and falls back to listing every PR back to the start of the repo, not just what's new since the last release. Skip `previous_tag_name` only if step 2's version has no matching tag yet (i.e. this is the first release ever):

   ```bash
   gh api -X POST "repos/<owner>/<repo>/releases/generate-notes" \
     -f tag_name="<new-version>" \
     -f target_commitish="release/<new-version>" \
     -f previous_tag_name="<prod's current version>" \
     --jq .body
   ```

   The generated link will reference `release/<new-version>` as the still-unmerged tip and `prod`'s last release as the base — leave the base side alone (it's a real, already-tagged ref), but rewrite only the trailing `<new-version>` endpoint to `release/<new-version>` if `generate-notes` substituted the bare tag name instead, so the link resolves before the tag exists.

7. **Open the PR against `prod`** (not `main`):

   ```bash
   gh pr create \
     --base prod \
     --head "release/<new-version>" \
     --title "v<new-version> Release" \
     --body "Automated <bump> version bump to \`<new-version>\`. Merging this will tag \`<new-version>\` and create release \`v<new-version>\`.

   <generated notes>"
   ```

8. **Report the PR link back to the user.** Do not merge it yourself.

## Why this shape

- `main`'s branch ruleset requires PRs with review; cutting the release branch off `main` means a release always ships whatever's actually been reviewed and merged there.
- `prod`'s branch ruleset blocks force-pushes and deletion but does not require PR review — merging the release PR is a plain fast-forward, which is allowed.
- Scoping `release-finalize.yml`'s trigger to `branches: [prod]` means ordinary PRs into `main` never schedule a release-related workflow run at all — this skill (run locally, not as a GitHub Action) is what replaces the old `release-prepare.yml` workflow_dispatch step.
