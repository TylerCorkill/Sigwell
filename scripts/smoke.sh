#!/usr/bin/env bash
# Post-deploy smoke check. Usage: bash scripts/smoke.sh <preview|production>
# Env: PUBLIC_DOMAIN (required), PREVIEW_ACCESS_ENABLED, CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET.
set -euo pipefail

env_name="${1:-}"
case "$env_name" in
  production)
    ingest="ingest.${PUBLIC_DOMAIN:?PUBLIC_DOMAIN is required}"
    app="app.${PUBLIC_DOMAIN}"
    ;;
  preview)
    ingest="ingest-preview.${PUBLIC_DOMAIN:?PUBLIC_DOMAIN is required}"
    app="app-preview.${PUBLIC_DOMAIN}"
    ;;
  *)
    echo "usage: $0 <preview|production>" >&2
    exit 2
    ;;
esac

# check <url> <jq filter> [extra curl args...]
check() {
  local url="$1" filter="$2"
  shift 2
  local body
  if ! body="$(curl -fsS --retry 5 --retry-delay 5 --retry-all-errors --max-time 10 "$@" "$url" 2>&1)" ||
    ! printf '%s' "$body" | jq -e "$filter" >/dev/null 2>&1; then
    echo "FAIL $url" >&2
    echo "$body" >&2
    exit 1
  fi
  echo "ok $url"
}

check "https://${ingest}/healthz" ".ok == true and .service == \"collector\" and .env == \"${env_name}\""
check "https://${ingest}/healthz/do" '.ok == true and .do == "pong"'

access_args=()
if [ "$env_name" = "preview" ] && [ "${PREVIEW_ACCESS_ENABLED:-false}" = "true" ]; then
  access_args=(-H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID:?}" -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET:?}")
fi
check "https://${app}/api/healthz" ".ok == true and .service == \"query\" and .env == \"${env_name}\"" "${access_args[@]+"${access_args[@]}"}"
