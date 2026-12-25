#!/bin/sh
# Rings the phone when the outside check has stopped running. GitHub cannot report its own silence (a scheduled workflow can be
# skipped, delayed for long, or switched off by GitHub after 60 days without activity in the repository), so this runs somewhere
# else: on the outside node (docs/outside-watch.md), from cron or a systemd timer, every 10 minutes:
#   OUTSIDE_NTFY_TOPIC=<the topic> sh outside-check-heartbeat.sh
# It reads the newest finished run of the workflow from GitHub's public API (no token, one request) and compares its start with the
# clock. Needs only sh, curl, sed and date. It tells once when the check goes quiet (a marker file) and once when it is back.
#   MAX_MINUTES     how old the newest finished run may be (default 30: six scheduled runs)
#   STATE_FILE      the marker (default /tmp/outside-check-heartbeat.quiet)
#   NTFY_URL        default https://ntfy.sh
#   CHECK_ONLY=1    prints what it found and sends nothing
set -u
REPO=${REPO:-konrad-dahl/TheCord}
WORKFLOW=${WORKFLOW:-outside-check.yml}
MAX_MINUTES=${MAX_MINUTES:-30}
STATE_FILE=${STATE_FILE:-/tmp/outside-check-heartbeat.quiet}
NTFY_URL=${NTFY_URL:-https://ntfy.sh}

tmp=$(mktemp) || exit 0
trap 'rm -f "$tmp"' EXIT
code=$(curl -sS --max-time 20 -o "$tmp" -w '%{http_code}' -H 'Accept: application/vnd.github+json' -H 'User-Agent: thecord-outside-check-heartbeat' \
  "https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/runs?per_page=1&status=completed") || code=000
# GitHub not answering says nothing about the check; a missing workflow (404) means nobody is watching
case "$code" in
  200) body=$(cat "$tmp") ;;
  404) body="" ;;
  *) echo "GitHub answered $code: not judging the check"; exit 0 ;;
esac
# run_started_at appears once per run object (the repository objects inside it carry other names)
started=$(printf '%s' "$body" | sed -n 's/.*"run_started_at": *"\([^"]*\)".*/\1/p' | head -n 1)
now=$(date +%s)
if [ -z "$started" ]; then age_min=999999; else
  then=$(date -d "$started" +%s 2>/dev/null) || { echo "cannot read the time $started"; exit 0; }
  age_min=$(( (now - then) / 60 ))
fi
echo "newest finished run of $WORKFLOW started ${age_min} min ago (limit $MAX_MINUTES)"

send() { # priority title text
  [ "${CHECK_ONLY:-}" = 1 ] && { echo "would send: $2"; return 1; }
  [ -n "${OUTSIDE_NTFY_TOPIC:-}" ] || { echo "OUTSIDE_NTFY_TOPIC is not set" >&2; return 1; }
  curl -fsS --max-time 20 -H "Priority: $1" -H "Title: $2" -d "$3" "$NTFY_URL/$OUTSIDE_NTFY_TOPIC" >/dev/null
}

if [ "$age_min" -gt "$MAX_MINUTES" ]; then
  if [ ! -e "$STATE_FILE" ]; then
    send 5 "TheCord: the outside check has stopped" "No run of the outside check has finished for ${age_min} minutes. The chat build is not being watched from outside. See https://github.com/$REPO/actions/workflows/$WORKFLOW" && : > "$STATE_FILE"
  fi
else
  if [ -e "$STATE_FILE" ]; then
    send 3 "TheCord: the outside check runs again" "The newest run started ${age_min} minutes ago." && rm -f "$STATE_FILE"
  fi
fi
