---
name: review-loop
description: Run a wr4pped-web PR through the review loop (wr4pped-web only). Each round uses the code-review skill, then fixes critical and important findings, and rounds repeat until one comes back clean. Then merge. Use when asked to "run it through the review loop" or to review, fix and merge a wr4pped-web PR.
---

# The review loop

Adapted from the loop Drew uses on ishList. If Drew says "run it through the review loop", that also approves the merge at the end. Nothing else needs asking, except the items under "Stop and ask Drew".

The loop is for PRs into `main` only. Release PRs (`release/x.x.y` into `prod`) are out of scope: merging one ships a release (see "Releases and deploys" below).

## Steps

1. **Start from a working PR.** This repo has no test suite, linter or CI on PRs, so the fast checks are manual. Before pushing, run `npm ci` if dependencies changed, then `node --check` on every changed `.js` file (`server.js`, `src/**`, `public/*.js`). If routes, templates or `server.js` changed, start the app (`npm start`, with the env vars from `README.md` > "Local development") and hit the changed pages or endpoints with `curl`. The app needs a reachable MySQL to start at all: `server.js` exits if `initSchema()` fails, so without MySQL no route can be curled and only `node --check` is possible. The GitHub login flow itself needs OAuth credentials and a browser, so `curl` can't complete it. Routes behind `requireAuth` don't need it: `requireAuth` in `src/session.js` only verifies a JWT signed with `SESSION_SECRET`, so mint one locally with `jsonwebtoken` (payload `{ userId, login }`, where `userId` is the `id` of a row you insert into the local `users` table) and send it with `-H 'Cookie: wr4pped_session=<jwt>'`. Publishing can't test a changed template: `POST /api/publish` picks the theme at random and a republish keeps the stored one. To check a template, insert a `wrapped_pages` row locally with `user_id` set to a local `users` row's `id`, any `gist_id`, `kind` and `theme` set to the changed file (for example `github` and `arcade`), `data` set to a sample blob and a unique `slug` of 8 characters from `src/wrap-id.js`'s alphabet (for example `tstpg234`; anything else 404s), then curl `/w/<slug>`. `user_id` and `gist_id` are `NOT NULL` and unique as a pair, so for each further changed theme either `UPDATE` that row's `theme` or insert a new row with a different `gist_id`. Say which checks couldn't run instead of skipping silently.
2. **Each round runs in a subagent.** Give it the PR number, the branch, what the PR does and these rules. It runs the `code-review` skill at level `high` on the diff against `main`.
3. **The same subagent fixes every critical or important finding.** It checks that each one is real, fixes it, re-runs the checks from step 1 on what it touched, then commits and pushes to the PR branch. It reports the findings and the fixes, lists the nits and optional findings without fixing them, and gives the pushed SHA, or says nothing changed.
4. **Start a new round on the new head.** The loop ends when a round on the final commit finds nothing critical or important. A round that pushed fixes never counts as the clean round.
5. **Security-sensitive PRs also get one `security-review` pass.** That means PRs touching GitHub OAuth or sessions (`src/routes/auth.js`, `src/session.js`, JWT or cookie handling), gist fetching (`src/github.js`), rendering gist JSON into theme templates (`src/routes/public.js`, `templates/`), SQL in `src/db.js` or `src/routes/api.js`, client-side rendering of user data (`public/*.js`, `public/*.html`, for example `innerHTML` in `public/dashboard.js`), middleware and auth mounting in `server.js`, or anything that reads secrets from env. Real findings from it get fixed the same way.
6. **Stop after 8 rounds.** If round 8 still finds important issues, stop and ask Drew, with the open findings.
7. **Bring the final head up to date.** If `main` has moved, merge it into the branch first and re-run the step 1 checks. Never rebase or force-push. The final head is the clean commit, or the merge of `main` right after it. If that merge had conflicts, or changed any file the PR touches, run another review round on the merged head before merging.
8. **Squash-merge the PR into `main`**, matching the repo's history. If GitHub refuses the merge (for example, a required review on `main`), stop and ask Drew. Never use `gh pr merge --admin` or otherwise bypass branch protection without his explicit OK. Then tell Drew the number of rounds, the important fixes in plain words, and any nits left open.

## Stop and ask Drew

- **A security finding whose fix is a judgement call.** Fix it yourself only when the fix is clearly right.
- **A fix that would change product behaviour**, such as what gets published, who can see a `/w/<slug>` page, the OAuth scopes requested, or how gist data is fetched or stored. Put the choice to Drew instead of deciding.
- **Release and deploy config.** Any edit to `.github/workflows/release-finalize.yml`, `.claude/skills/generate-release/`, the `version` in `package.json`, or the `prod` branch needs Drew's explicit OK, even mid-loop.
- **The data blob contract.** `validateWrappedBlob` in `src/github.js` and the `templates/<kind>/` files must accept the JSON the wr4pped skills write. A change that would reject blobs the skills produce today, or need a new field from them, needs Drew's OK and a matching PR in the wr4pped repo.
- **Schema changes.** Any change to the `CREATE TABLE` statements in `src/db.js`, however small. `initSchema` only runs `CREATE TABLE IF NOT EXISTS` and there are no migrations, so an edit never reaches the existing production tables. A new column or index works locally on a fresh database and breaks in production. Bring Drew the change with a migration plan.

## Releases and deploys

Merging to `main` doesn't release or deploy anything. A release is cut separately with the `generate-release` skill, and its PR into `prod` is merged only when Drew means to ship it. Deploying is a manual Git sync or zip upload in the Node.js Hosting UI.

## Reporting

- **Progress:** keep the thread checklist current with the round count and the important fixes so far, for example "Review-and-fix loop on PR #20 (round 3 running, 4 important fixes so far)".
- **Manual checks:** if a fix needs checking on the live site after the next deploy (OAuth callback, a theme rendering, the dashboard), list it in the final report so it can be checked once the release is out.

## Past runs

| PR | What | Rounds | Important fixes |
| --- | --- | --- | --- |
