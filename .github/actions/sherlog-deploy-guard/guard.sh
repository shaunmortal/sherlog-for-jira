#!/usr/bin/env bash
# Ask Sherlog's deploy guard about one deploy (action.yml beside this runs it): POST {"service", "commit"} to the
# address with the secret as `Authorization: Bearer`, read from standard input by curl, so it is on no command line and
# never printed. Exits 0 on 200 (clear, or not checked and let through), 1 on anything else, printing Sherlog's fixed
# words as a GitHub Actions error. The service and commit are checked here as the guard checks them, so the JSON is
# built from nothing that needs quoting.
set -uo pipefail

fail() { echo "::error title=$1::$2"; exit 1; }

url="${SHERLOG_GUARD_URL:-}"
service="${SHERLOG_SERVICE:-}"
commit="${SHERLOG_COMMIT:-}"
[[ -n "$url" && -n "${SHERLOG_GUARD_SECRET:-}" ]] || fail 'Not sent to Sherlog' 'the url and secret inputs are required'
[[ "$service" =~ ^[A-Za-z]([A-Za-z0-9-]{0,38}[A-Za-z0-9])?$ ]] || fail 'Not sent to Sherlog' "service must be a service's name, such as checkout"
[[ -z "$commit" || "$commit" =~ ^[0-9A-Fa-f]{7,64}$ ]] || fail 'Not sent to Sherlog' 'commit must be a commit SHA in hex'

body="{\"service\": \"$service\"${commit:+, \"commit\": \"$commit\"}}"
words="$(mktemp)"
trap 'rm -f "$words"' EXIT
status="$(printf 'Authorization: Bearer %s\n' "$SHERLOG_GUARD_SECRET" | curl -sS --max-time 60 -o "$words" -w '%{http_code}' \
  -X POST -H @- -H 'Content-Type: application/json' --data-binary "$body" "$url" 2>&1)" \
  || fail "Sherlog's deploy guard did not answer" "${status#000}"  # curl's own words, after the 000 it gives as no status
said="$(head -c 500 "$words")"
case "$status" in
  200) echo "Sherlog: $said" ;;
  409) fail 'Held by Sherlog' "$said" ;;
  *) fail "Sherlog's deploy guard answered $status" "$said" ;;
esac
