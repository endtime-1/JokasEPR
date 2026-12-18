#!/usr/bin/env bash
# ============================================================================
# Jokas ERP - "is everything alive?" check, run every 5 minutes by cron.
# ----------------------------------------------------------------------------
# Checks, on the server itself:
#   - the API answers /health (which also proves the database answers)
#   - the website and the shop answer
#   - the disk is not nearly full
# Then it reports to Healthchecks.io (a free outside service). If this script stops reporting,
# or reports a failure, Healthchecks.io emails you. That also covers the whole server being down,
# which no check running ON the server could ever tell you.
#
# The report address is a secret, kept in one file only the deploy user can read:
#     /opt/jokas/shared/heartbeat.url        (one line: the "ping URL" Healthchecks.io gives you)
# Without that file the checks still run and are written to the log, but nothing is sent.
#
# Install (as the deploy user):
#     */5 * * * * bash /opt/jokas/bin/heartbeat.sh >> /opt/jokas/backups/heartbeat.log 2>&1
# ============================================================================
set -u

URL_FILE="${HEARTBEAT_URL_FILE:-/opt/jokas/shared/heartbeat.url}"
# The addresses can be overridden (for testing); on the server the defaults are right.
API_URL="${HEARTBEAT_API_URL:-http://127.0.0.1:4001/health}"
WEB_URL="${HEARTBEAT_WEB_URL:-http://127.0.0.1:3000/}"
SHOP_URL="${HEARTBEAT_SHOP_URL:-http://127.0.0.1:3002/}"
PROBLEMS=""
add() { PROBLEMS="${PROBLEMS}${PROBLEMS:+; }$1"; }

api="$(curl -s -m 8 "$API_URL" || true)"
[ "$api" = "ok" ] || add "API/database not answering (got: '${api:-nothing}')"

web="$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$WEB_URL" || true)"
case "$web" in 200|301|302|307|308) ;; *) add "website returned ${web:-nothing}" ;; esac

shop="$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$SHOP_URL" || true)"
[ "$shop" = "200" ] || add "shop returned ${shop:-nothing}"

used="$(df --output=pcent / | tail -n 1 | tr -dc '0-9')"
[ -n "$used" ] && [ "$used" -lt 90 ] || add "disk is ${used:-?}% full"

STAMP="$(date -Is)"
if [ -z "$PROBLEMS" ]; then
  echo "[$STAMP] ok"
  KIND=""
else
  echo "[$STAMP] PROBLEM: $PROBLEMS"
  KIND="/fail"
fi

if [ -r "$URL_FILE" ]; then
  PING="$(head -n 1 "$URL_FILE" | tr -d '[:space:]')"
  if [ -n "$PING" ]; then
    # a failure sends the problem text along, so the email says what is wrong
    curl -fsS -m 10 --retry 2 --data-raw "${PROBLEMS:-ok}" "${PING}${KIND}" >/dev/null 2>&1 || echo "[$STAMP] could not reach the alert service"
  fi
fi
[ -z "$PROBLEMS" ]
