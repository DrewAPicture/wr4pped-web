#!/usr/bin/env bash
# Deploy the checked-out commit to GoDaddy Node.js Hosting through the Hosting API.
#
# This does what the two buttons in the hosting panel do:
#   1. "Update preview": upload a zip of the source to the app's preview environment.
#   2. "Publish to live": promote preview to the live (publish) environment.
#
# Environment:
#   GODADDY_PAT     required. Personal Access Token with hosting.application:read,
#                   hosting.source:read, hosting.source:write and
#                   hosting.deployment:execute.
#   GODADDY_APP_ID  optional. The app to deploy. When unset, the account's only
#                   Node.js app is used; with several apps it must be set.
#   PUBLISH         optional. "true" (default) publishes to live after the
#                   upload; "false" stops once preview is updated; "only"
#                   skips the upload and publishes what is already in preview
#                   (use it after checking a preview-only run, so the build
#                   that was checked is the one that goes live).
#
# Docs: https://developer.godaddy.com/en/docs/api-users/hosting/workflows/deploy-nodejs-app
set -euo pipefail

API="https://api.godaddy.com/v1/hosting"
PUBLISH="${PUBLISH:-true}"
case "$PUBLISH" in
  true|false|only) ;;
  *) echo "::error::PUBLISH must be true, false or only (got '$PUBLISH')" >&2; exit 1 ;;
esac
POLL_SECONDS=10  # stays under the 10 requests/minute low end of the rate limit
POLL_TIMEOUT_SECONDS=900

: "${GODADDY_PAT:?GODADDY_PAT is not set. Add it as a secret in the production environment, not as a repository secret.}"

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT

# api METHOD PATH [extra curl args...]
# Prints the response body and keeps the headers in $workdir/headers.
# Retries on 429, 5xx and network errors (and 404 when RETRY_404=1, for a job
# that was just created), fails on any other non-2xx.
api() {
  local method="$1" path="$2"; shift 2
  local attempt status body_file="$workdir/body"
  for attempt in 1 2 3 4 5; do
    status="$(curl -sS --connect-timeout 20 --max-time 300 -o "$body_file" -D "$workdir/headers" -w '%{http_code}' -X "$method" \
      -H "Authorization: Bearer $GODADDY_PAT" \
      -H "Accept: application/json" \
      "$@" "$API$path")" || status="000"
    case "$status" in
      2??) cat "$body_file"; return 0 ;;
      429|5??|000|404)
        if [[ "$status" == "404" && "${RETRY_404:-}" != "1" ]]; then
          echo "::error::$method $path returned 404" >&2
          cat "$body_file" >&2; echo >&2
          return 1
        fi
        (( attempt == 5 )) && break
        echo "::warning::$method $path returned $status (attempt $attempt), retrying" >&2
        sleep $((attempt * 10)) ;;
      *)
        echo "::error::$method $path returned $status" >&2
        cat "$body_file" >&2; echo >&2
        return 1 ;;
    esac
  done
  echo "::error::$method $path kept failing; giving up" >&2
  cat "$body_file" >&2; echo >&2
  return 1
}

# extract_id FIELD: pull the new job's id out of the last api call's 202
# response. The docs don't show the response body, so try the job-specific
# FIELD (importId or deploymentId) first, so a wrapper's own id isn't picked,
# then the likely generic names (string or number), then the links[rel=self]
# URL, then the Location header.
extract_id() {
  local field="$1" id
  id="$(jq -r --arg f "$field" '
    objects
    | [ .[$f], .id, .operationId,
        ((.links // [])[]? | objects | select(.rel == "self") | .href | strings | split("/") | last) ]
    | map(select(type == "string" or type == "number") | tostring | select(. != ""))
    | first // empty' 2>/dev/null)" || id=""
  if [[ -z "$id" ]]; then
    id="$(tr -d '\r' <"$workdir/headers" | sed -n 's/^[Ll]ocation:[[:space:]]*//p' | tail -n1)"
    id="${id%%\?*}"; id="${id%/}"; id="${id##*/}"
  fi
  printf '%s' "$id"
}

# wait_for PATH LABEL: poll until status is COMPLETED, fail on FAILED or timeout.
wait_for() {
  local path="$1" label="$2" waited=0 body status
  while :; do
    body="$(RETRY_404=1 api GET "$path")"
    status="$(jq -r '.status // empty' <<<"$body" 2>/dev/null)" || status=""
    echo "$label: ${status:-unknown}"
    case "${status^^}" in
      COMPLETED|SUCCEEDED|SUCCESS) return 0 ;;
      FAILED|ERROR|CANCELLED|CANCELED)
        echo "::error::$label $status" >&2
        jq . <<<"$body" >&2 || echo "$body" >&2
        return 1 ;;
    esac
    if (( waited >= POLL_TIMEOUT_SECONDS )); then
      echo "::error::$label still ${status:-unknown} after ${POLL_TIMEOUT_SECONDS}s" >&2
      jq . <<<"$body" >&2 || echo "$body" >&2
      return 1
    fi
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
}

# 1. Find the app.
app_id="${GODADDY_APP_ID:-}"
if [[ -z "$app_id" ]]; then
  apps="$(api GET "/apps?appType=NODEJS")"
  # The list may be a bare array or wrapped in an object.
  list='if type == "array" then . else (.items // .apps // .data // []) end'
  count="$(jq "$list | length" <<<"$apps")"
  if [[ "$count" != "1" ]]; then
    echo "::error::Found $count Node.js apps; set the GODADDY_APP_ID repository variable to pick one." >&2
    jq -r "$list | .[] | \"  \\(.id)  \\(.name // \"\")\"" <<<"$apps" >&2 || true
    exit 1
  fi
  app_id="$(jq -r "$list | .[0] | (.id // .appId // empty) | tostring" <<<"$apps")"
  if [[ -z "$app_id" ]]; then
    echo "::error::Couldn't find the app id in the apps list; set the GODADDY_APP_ID repository variable." >&2
    jq . <<<"$apps" >&2 || echo "$apps" >&2
    exit 1
  fi
fi
echo "App: $app_id"

# 2-3. Zip the source and upload it to preview. git archive only includes
#      tracked files, so .env and node_modules never go in; the platform runs
#      npm install itself.
update_preview() {
  local zip="$workdir/source.zip" import import_id
  git archive --format=zip -o "$zip" HEAD -- . ':(exclude).github' ':(exclude).claude'
  echo "Source: $(git rev-parse --short HEAD) ($(du -h "$zip" | cut -f1))"
  if (( $(stat -c %s "$zip") >= 100 * 1024 * 1024 )); then
    echo "::error::The source zip is over the platform's 100 MB limit." >&2
    exit 1
  fi

  # ZIP uploads are refused while the app is connected to a GitHub repository.
  if ! import="$(api POST "/apps/$app_id/imports" \
    -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" \
    -F "file=@$zip;type=application/zip")"; then
    echo "::error::Upload refused. If the app is connected to GitHub in the hosting panel, disconnect it there: ZIP uploads only work once Git sync is off." >&2
    exit 1
  fi
  import_id="$(extract_id importId <<<"$import")"
  if [[ -z "$import_id" ]]; then
    echo "::error::Couldn't find the import id in the upload response:" >&2
    echo "$import" >&2
    exit 1
  fi
  wait_for "/apps/$app_id/imports/$import_id" "Preview update"
}

if [[ "$PUBLISH" == "only" ]]; then
  echo "Skipping the upload (PUBLISH=only); publishing what is already in preview."
else
  update_preview
  if [[ "$PUBLISH" == "false" ]]; then
    echo "Preview updated. Skipping publish (PUBLISH=false)."
    exit 0
  fi
fi

# 4. Publish to live.
deployment="$(api POST "/apps/$app_id/deployments" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: $(cat /proc/sys/kernel/random/uuid)" \
  -d '{}')"
deployment_id="$(extract_id deploymentId <<<"$deployment")"
if [[ -z "$deployment_id" ]]; then
  echo "::error::Couldn't find the deployment id in the publish response:" >&2
  echo "$deployment" >&2
  exit 1
fi
wait_for "/apps/$app_id/deployments/$deployment_id" "Publish to live"

# 5. Report the live environment's state.
# Best effort: a failure here shouldn't mark a finished deploy as failed.
{ api GET "/apps/$app_id/status" 2>/dev/null | jq '{status, variants}'; } || echo "Couldn't read the app status."
if [[ "$PUBLISH" == "only" ]]; then
  echo "Published preview to live."
else
  echo "Published $(git rev-parse --short HEAD) to live."
fi
