#!/usr/bin/env bash
# ============================================================================
# Jokas ERP — health monitor. Run every 5 minutes from cron as the `deploy` user.
# ----------------------------------------------------------------------------
#   */5 * * * *  bash /opt/jokas/app/infra/vps/monitor.sh >> /opt/jokas/monitor/monitor.log 2>&1
#
# Read-only: it only looks (curl, pm2 list, df, free, file dates) and writes its own small state files under
# /opt/jokas/monitor. It never touches the application, the database or the uploads.
#
# What it watches: API health, web site, online shop, the three pm2 processes, disk space, memory, the age of the
# newest nightly backup, and (if MONITOR_HOST is set) how long the TLS certificate has left.
#
# Alerts go by email using the same SMTP account the ERP already sends from (.env: SMTP_*). Set ALERT_EMAIL in .env to
# the address(es) that should receive them, comma separated. Without it the monitor only writes its log and status file.
# A problem must be seen twice in a row (about 10 minutes) before the first email, it repeats hourly while it lasts,
# and a "recovered" email follows when it clears. If the whole server is down it cannot email: also add a free external
# uptime check (see docs/monitoring.md).
# ============================================================================
set -uo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE_DIR="/opt/jokas/monitor/state"
STATUS_FILE="/opt/jokas/monitor/status.txt"
BACKUP_DIR="/opt/jokas/backups"
mkdir -p "$STATE_DIR"

envval() { grep "^$1=" "$REPO_DIR/.env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d '"'; }
ALERT_EMAIL="$(envval ALERT_EMAIL)"
MONITOR_HOST="$(envval MONITOR_HOST)"
DISK_LIMIT="$(envval MONITOR_DISK_PERCENT)"; DISK_LIMIT="${DISK_LIMIT:-85}"
MEM_LIMIT="$(envval MONITOR_MEM_PERCENT)";   MEM_LIMIT="${MEM_LIMIT:-92}"

now() { date -Is; }

# ── send an email through the ERP's own SMTP account ─────────────────────────
send_mail() { # subject, body
  [ -n "$ALERT_EMAIL" ] || return 0
  local host port user pass from fromname cnf mail
  host="$(envval SMTP_HOST)"; port="$(envval SMTP_PORT)"; user="$(envval SMTP_USER)"; pass="$(envval SMTP_PASS)"
  from="$(envval SMTP_FROM_ADDRESS)"; fromname="$(envval SMTP_FROM_NAME)"
  [ -n "$host" ] && [ -n "$user" ] && [ -n "$pass" ] || { echo "[$(now)] mail not sent: SMTP settings missing"; return 0; }
  umask 077
  cnf="$(mktemp)"; mail="$(mktemp)"
  printf 'user = "%s:%s"\n' "$user" "$pass" > "$cnf"
  {
    printf 'From: "%s" <%s>\r\n' "${fromname:-Jokas ERP}" "${from:-$user}"
    printf 'To: %s\r\n' "$ALERT_EMAIL"
    printf 'Subject: %s\r\n' "$1"
    printf 'Content-Type: text/plain; charset=UTF-8\r\n\r\n'
    printf '%s\r\n\r\nServer: %s\r\nTime: %s\r\n' "$2" "$(hostname)" "$(now)"
  } > "$mail"
  local rcpt=() a
  IFS=',' read -ra addrs <<< "$ALERT_EMAIL"
  for a in "${addrs[@]}"; do rcpt+=(--mail-rcpt "$(echo "$a" | xargs)"); done
  curl -sS -m 30 --ssl-reqd "smtps://${host}:${port:-465}" --mail-from "${from:-$user}" "${rcpt[@]}" \
       -K "$cnf" -T "$mail" >/dev/null 2>>"$STATE_DIR/mail-errors.log" \
    || echo "[$(now)] mail sending failed (see $STATE_DIR/mail-errors.log)"
  rm -f "$cnf" "$mail"
}

# ── one check: name, problem text (empty = healthy) ──────────────────────────
declare -a SUMMARY=()
report() {
  local name="$1" problem="$2" f="$STATE_DIR/$1" fails=0 alerted=0
  [ -f "$f" ] && read -r fails alerted < "$f"
  if [ -z "$problem" ]; then
    SUMMARY+=("ok    $name")
    if [ "${alerted:-0}" -gt 0 ]; then
      send_mail "[Jokas ERP] RECOVERED: $name" "$name is healthy again."
      echo "[$(now)] recovered: $name"
    fi
    rm -f "$f"
    return
  fi
  fails=$((fails + 1))
  SUMMARY+=("FAIL  $name — $problem")
  echo "[$(now)] problem: $name — $problem (seen $fails time(s))"
  # first email on the 2nd sighting, then again every 12th (about hourly)
  if [ "$fails" -eq 2 ] || { [ "$fails" -gt 2 ] && [ $(( (fails - 2) % 12 )) -eq 0 ]; }; then
    send_mail "[Jokas ERP] PROBLEM: $name" "$name — $problem"
    alerted=1
  fi
  echo "$fails ${alerted:-0}" > "$f"
}

# ── the checks ───────────────────────────────────────────────────────────────
code() { local c; c=$(curl -sS -m 8 -o /dev/null -w '%{http_code}' "$1" 2>/dev/null) || true; echo "${c:-000}"; }

c=$(code http://127.0.0.1:4001/health)
if [ "$c" = "200" ]; then report api ""; else report api "health address answered $c (expected 200)"; fi

c=$(code http://127.0.0.1:3000/)
case "$c" in 200|301|302|307|308) report web "";; *) report web "web site answered $c";; esac

c=$(code http://127.0.0.1:3002/)
case "$c" in 200|301|302|307|308) report shop "";; *) report shop "online shop answered $c";; esac

# pm2 processes (pm2 belongs to the deploy user, which is who runs this)
if command -v pm2 >/dev/null 2>&1; then
  off=$(pm2 jlist 2>/dev/null | node -e '
    let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{
      const l=JSON.parse(s).filter(p=>["jokas-api","jokas-web","jokas-storefront"].includes(p.name));
      const bad=l.filter(p=>p.pm2_env.status!=="online").map(p=>p.name+" is "+p.pm2_env.status);
      const missing=["jokas-api","jokas-web","jokas-storefront"].filter(n=>!l.find(p=>p.name===n)).map(n=>n+" is missing");
      console.log(bad.concat(missing).join("; "));}catch(e){console.log("could not read pm2")}})' 2>/dev/null)
  report processes "$off"
fi

used=$(df -P / | awk 'NR==2{gsub("%","",$5);print $5}'); case "$used" in ""|*[!0-9]*) used=0;; esac
if [ "${used:-0}" -ge "$DISK_LIMIT" ]; then report disk "disk is ${used}% full (limit ${DISK_LIMIT}%)"; else report disk ""; fi

mem=$(free | awk '/^Mem:/{printf "%d", ($3/$2)*100}')
if [ "${mem:-0}" -ge "$MEM_LIMIT" ]; then report memory "memory is ${mem}% used (limit ${MEM_LIMIT}%)"; else report memory ""; fi

# newest nightly database backup should be less than 26 hours old
newest=$(find "$BACKUP_DIR" -maxdepth 1 -name 'db-*.sql.gz' -printf '%T@\n' 2>/dev/null | sort -n | tail -1)
if [ -z "$newest" ]; then report backup "no database backup found in $BACKUP_DIR"
else
  age=$(( $(date +%s) - ${newest%.*} ))
  if [ "$age" -gt 93600 ]; then report backup "newest database backup is $((age / 3600)) hours old"; else report backup ""; fi
fi

if [ -n "$MONITOR_HOST" ] && command -v openssl >/dev/null 2>&1; then
  end=$(echo | openssl s_client -servername "$MONITOR_HOST" -connect "$MONITOR_HOST:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)
  if [ -z "$end" ]; then report certificate "could not read the certificate of $MONITOR_HOST"
  else
    days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 ))
    if [ "$days" -lt 14 ]; then report certificate "certificate expires in $days days"; else report certificate ""; fi
  fi
fi

{ echo "Checked $(now)"; printf '%s\n' "${SUMMARY[@]}"; } > "$STATUS_FILE"
