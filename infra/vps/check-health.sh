#!/usr/bin/env bash
# ============================================================================
# Jokas ERP — read-only server check (code vs GitHub, and backups)
# ----------------------------------------------------------------------------
# Changes nothing in the app, the database or the backups, and prints no
# passwords. Run as the `deploy` user, from /opt/jokas/app:
#
#   git fetch origin check-1 && git show FETCH_HEAD:infra/vps/check-health.sh | bash
#
# The fetched commit is what the server's code is compared against.
# ============================================================================

APP="${JOKAS_APP:-/opt/jokas/app}"
BACKUPS="${JOKAS_BACKUPS:-/opt/jokas/backups}"
LIVE="${JOKAS_LIVE:-/opt/jokas/live}"

main() {
  cd "$APP" || { echo "Cannot open $APP"; return 1; }
  REV="$(git rev-parse --verify FETCH_HEAD 2>/dev/null)" || { echo "Run 'git fetch origin check-1' first."; return 1; }
  TMP="$(mktemp -d)" || return 1
  trap 'rm -rf "$TMP"' EXIT
  SUMMARY="$TMP/summary"; : > "$SUMMARY"
  verdict() { printf '  %-8s %s\n' "$1" "$2" >> "$SUMMARY"; }

  echo "==== JOKAS SERVER CHECK  $(date '+%Y-%m-%d %H:%M %Z') ===="

  # ─── 1. Code on the server vs GitHub ──────────────────────────────────────
  echo
  echo "== 1. CODE =="
  echo "server branch: $(git rev-parse --abbrev-ref HEAD)  commit: $(git rev-parse --short HEAD)"
  echo "compared with GitHub commit: $(git rev-parse --short "$REV")"
  git --no-optional-locks status --porcelain > "$TMP/status" 2>/dev/null
  echo "git status: $(grep -vc '^??' "$TMP/status") changed, $(grep -c '^??' "$TMP/status") untracked"

  git -c core.quotePath=false ls-tree -r "$REV" -- apps packages |
    awk -F'\t' '{ split($1, a, " "); if (a[1] != "120000") print a[3] "\t" $2 }' > "$TMP/want"
  : > "$TMP/present"; : > "$TMP/missing"
  while IFS=$'\t' read -r _ path; do
    if [ -f "$path" ]; then echo "$path" >> "$TMP/present"; else echo "$path" >> "$TMP/missing"; fi
  done < "$TMP/want"
  git hash-object --stdin-paths < "$TMP/present" > "$TMP/hashes"
  paste "$TMP/hashes" "$TMP/present" > "$TMP/have"
  awk -F'\t' 'NR==FNR { want[$2] = $1; next } want[$2] != $1' "$TMP/want" "$TMP/have" > "$TMP/differ"

  # For each differing file: is the server's version an older one that GitHub
  # already has, or something that exists nowhere on GitHub?
  : > "$TMP/older"; : > "$TMP/unknown"
  while IFS=$'\t' read -r hash path; do
    if git log --remotes "$REV" --format= --raw --no-abbrev --no-renames -- "$path" 2>/dev/null |
        awk -v h="$hash" '$3 == h || $4 == h { found = 1 } END { exit !found }'; then
      echo "$path" >> "$TMP/older"
    else
      echo "$path" >> "$TMP/unknown"
    fi
  done < "$TMP/differ"

  # Files the server has that the GitHub copy does not.
  find apps packages \( -name node_modules -o -name .next -o -name .next-new -o -name dist \
      -o -name .turbo -o -name uploads -o -name generated -o -name coverage \) -prune \
      -o -type f ! -name '*.tsbuildinfo' ! -name next-env.d.ts -print 2>/dev/null | LC_ALL=C sort > "$TMP/disk"
  cut -f2 "$TMP/want" | LC_ALL=C sort > "$TMP/tracked"
  LC_ALL=C comm -23 "$TMP/disk" "$TMP/tracked" > "$TMP/extra-all"
  git -c core.quotePath=false check-ignore --stdin < "$TMP/extra-all" 2>/dev/null | LC_ALL=C sort > "$TMP/ignored"
  LC_ALL=C comm -23 "$TMP/extra-all" "$TMP/ignored" > "$TMP/extra"

  total=$(wc -l < "$TMP/want"); differ=$(wc -l < "$TMP/differ"); missing=$(wc -l < "$TMP/missing")
  older=$(wc -l < "$TMP/older"); unknown=$(wc -l < "$TMP/unknown"); extra=$(wc -l < "$TMP/extra")
  echo "files on GitHub: $total   same on server: $((total - differ - missing))"
  show() { # title, list file
    n=$(wc -l < "$2"); [ "$n" -eq 0 ] && return
    echo "$1: $n"
    head -n 20 "$2" | sed 's/^/    /'
    [ "$n" -gt 20 ] && echo "    ... and $((n - 20)) more"
  }
  show "server has an OLDER version" "$TMP/older"
  show "server version NOT FOUND on GitHub" "$TMP/unknown"
  show "on GitHub but missing on server" "$TMP/missing"
  show "only on server" "$TMP/extra"

  if [ $((differ + missing + extra)) -eq 0 ]; then verdict OK "server code matches GitHub"
  else
    [ $((older + missing)) -gt 0 ] && verdict CHECK "server is behind GitHub on $((older + missing)) file(s)"
    [ $((unknown + extra)) -gt 0 ] && verdict CHECK "$((unknown + extra)) file(s) exist only on the server"
  fi

  # Was the running app built after the last code change?
  stale() { # label, built file, folders...
    label="$1"; built="$2"; shift 2
    if [ ! -f "$built" ]; then echo "$label: no build found at $built"; verdict CHECK "$label build not found"; return; fi
    n=$(find "$@" -type f -newer "$built" ! -path '*/node_modules/*' ! -path '*/dist/*' ! -path '*/.next*' ! -name '*.tsbuildinfo' ! -name next-env.d.ts 2>/dev/null | wc -l)
    echo "$label built: $(date -r "$built" '+%Y-%m-%d %H:%M')   code files changed since: $n"
    if [ "$n" -gt 0 ]; then verdict CHECK "$label has code that is not deployed yet"; fi
  }
  stale "API" apps/api/dist/main.js apps/api/src packages
  stale "web" "$LIVE/web/apps/web/server.js" apps/web packages

  # ─── 2. Backups ───────────────────────────────────────────────────────────
  echo
  echo "== 2. BACKUPS =="
  cron="$( { crontab -l 2>/dev/null; cat /etc/crontab /etc/cron.d/* 2>/dev/null; } | grep -v '^[[:space:]]*#' | grep 'backup\.sh')"
  if [ -n "$cron" ]; then
    echo "scheduled:"; echo "$cron" | sed 's/^/    /'
    verdict OK "a nightly backup is scheduled"
  else
    echo "scheduled: NO backup.sh line found for user $(id -un) or in /etc/cron.d"
    verdict PROBLEM "no scheduled backup found"
  fi

  ls -1t "$BACKUPS"/db-*.sql.gz > "$TMP/dumps" 2>/dev/null
  dumps=$(wc -l < "$TMP/dumps")
  echo "database backups kept in $BACKUPS: $dumps"
  head -n 5 "$TMP/dumps" | while read -r f; do
    echo "    $(date -r "$f" '+%Y-%m-%d %H:%M')  $(du -h "$f" | cut -f1)  $(basename "$f")"
  done
  newest="$(head -n 1 "$TMP/dumps")"
  if [ -z "$newest" ]; then
    verdict PROBLEM "there is no database backup"
  else
    age=$(( ($(date +%s) - $(date -r "$newest" +%s)) / 3600 ))
    if [ "$age" -le 26 ]; then verdict OK "newest database backup is ${age}h old"
    else verdict PROBLEM "newest database backup is $((age / 24)) day(s) old"; fi
    if gzip -t "$newest" 2>/dev/null && zcat "$newest" 2>/dev/null | tail -n 5 | grep -q "Dump completed"; then
      echo "newest dump: complete, $(zcat "$newest" | grep -c '^CREATE TABLE') tables"
      verdict OK "newest backup file is complete"
    else
      echo "newest dump: DAMAGED, unfinished or unreadable"
      verdict PROBLEM "newest backup file is damaged or unfinished"
    fi
  fi

  uploads="$(ls -1t "$BACKUPS"/uploads-*.tar.gz 2>/dev/null | head -n 1)"
  if [ -n "$uploads" ]; then
    echo "newest uploads archive: $(date -r "$uploads" '+%Y-%m-%d %H:%M')  $(du -h "$uploads" | cut -f1)"
  else
    echo "uploads archive: none"
    verdict CHECK "uploaded files (photos, attachments) have no backup"
  fi
  if [ -f "$BACKUPS/backup.log" ]; then
    echo "last lines of backup.log:"; tail -n 4 "$BACKUPS/backup.log" | sed 's/^/    /'
  else
    echo "backup.log: none"
  fi

  offsite="$( { grep -E '^[[:space:]]*(rclone|rsync|scp) ' infra/vps/backup.sh 2>/dev/null; crontab -l 2>/dev/null | grep -v '^[[:space:]]*#' | grep -E 'rclone|rsync|scp'; } )"
  if [ -n "$offsite" ]; then
    echo "off-server copy: configured"; verdict OK "an off-server copy is configured (not tested)"
  else
    echo "off-server copy: none found for user $(id -un)"
    verdict PROBLEM "backups stay on this server only"
  fi

  # ─── 3. Server health ─────────────────────────────────────────────────────
  echo
  echo "== 3. SERVER =="
  df -h "$APP" | awk 'NR==2 { print "disk: " $3 " used of " $2 " (" $5 " full), " $4 " free" }'
  full=$(df -P "$APP" | awk 'NR==2 { sub("%", "", $5); print $5 }')
  [ "${full:-0}" -ge 85 ] && verdict CHECK "disk is ${full}% full"
  if [ -f /var/run/reboot-required ]; then
    echo "reboot: pending"; verdict CHECK "the server is waiting for a reboot"
  fi
  if command -v pm2 >/dev/null 2>&1 && [ -S "${PM2_HOME:-$HOME/.pm2}/rpc.sock" ]; then
    # Only names, state and restart counts — never the environment.
    pm2 jlist 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{for(const p of JSON.parse(s.slice(s.indexOf("[{"))))console.log("process "+p.name+": "+p.pm2_env.status+", restarts "+p.pm2_env.restart_time)}catch(e){console.log("process list unreadable")}})'
  fi
  if curl -fsS -m 5 -o /dev/null http://127.0.0.1:4001/health 2>/dev/null; then
    echo "API answers: yes"; verdict OK "API is answering"
  else
    echo "API answers: NO"; verdict PROBLEM "API did not answer"
  fi

  echo
  echo "== SUMMARY =="
  cat "$SUMMARY"
  echo "(A restore has not been tested by this check.)"
  echo "==== END — copy everything from the top line down to here ===="
}

main </dev/null
