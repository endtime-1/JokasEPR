#!/usr/bin/env bash
# ============================================================================
# Jokas ERP — nightly backup (DB dump + uploaded files), local retention.
# ----------------------------------------------------------------------------
# Install as a real cron job (the VPS HAS cron, unlike the old shared host):
#     crontab -e   # as the `deploy` user
#     15 2 * * *  /opt/jokas/app/infra/vps/backup.sh >> /opt/jokas/backups/backup.log 2>&1
#
# Keeps 14 daily copies. For off-site safety, add an `rclone copy` line at the
# end pointing at Backblaze B2 / Cloudflare R2 / Google Drive.
# ============================================================================
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKUP_DIR="/opt/jokas/backups"
UPLOADS_DIR="/opt/jokas/shared/uploads"
RETENTION_DAYS=14
STAMP=$(date +%Y%m%d-%H%M%S)

mkdir -p "$BACKUP_DIR"
DATABASE_URL=$(grep '^DATABASE_URL=' "$REPO_DIR/.env" | head -1 | cut -d= -f2- | tr -d '"')

_u="${DATABASE_URL#mysql://}"
DB_USER="${_u%%:*}"; _ap="${_u#*:}"
DB_PASS="${_ap%@*}"; _hp="${_ap##*@}"
DB_HOST="${_hp%%[:/*]*}"; _ah="${_hp#"$DB_HOST"}"
case "$_ah" in :*) DB_PORT="${_ah#:}"; DB_PORT="${DB_PORT%%/*}" ;; *) DB_PORT="3306" ;; esac
DB_NAME="${_hp#*/}"; DB_NAME="${DB_NAME%%[?#]*}"

umask 077
CNF=$(mktemp)
printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword=%s\n' \
  "$DB_HOST" "$DB_PORT" "$DB_USER" "$DB_PASS" > "$CNF"
trap 'rm -f "$CNF"' EXIT

echo "[$(date -Is)] dumping database $DB_NAME"
mariadb-dump --defaults-file="$CNF" --single-transaction --routines --triggers \
  "$DB_NAME" | gzip > "$BACKUP_DIR/db-$STAMP.sql.gz"

echo "[$(date -Is)] archiving uploads"
tar -czf "$BACKUP_DIR/uploads-$STAMP.tar.gz" -C "$(dirname "$UPLOADS_DIR")" "$(basename "$UPLOADS_DIR")"

echo "[$(date -Is)] pruning backups older than $RETENTION_DAYS days"
find "$BACKUP_DIR" -name 'db-*.sql.gz'      -mtime +$RETENTION_DAYS -delete
find "$BACKUP_DIR" -name 'uploads-*.tar.gz' -mtime +$RETENTION_DAYS -delete

echo "[$(date -Is)] done: $(du -sh "$BACKUP_DIR" | cut -f1) in $BACKUP_DIR"

# ── Off-site copy ────────────────────────────────────────────────────────────
# Sent encrypted (rclone "crypt" remote named offsite-crypt, set up once by the owner: see docs/backup-offsite.md).
# Until that remote exists this block does nothing, so the nightly job keeps working exactly as before.
OFFSITE_REMOTE="offsite-crypt"
OFFSITE_KEEP_DAYS=30
if command -v rclone >/dev/null 2>&1 && rclone listremotes 2>/dev/null | grep -q "^${OFFSITE_REMOTE}:"; then
  echo "[$(date -Is)] sending to off-site storage (encrypted)"
  if rclone copy "$BACKUP_DIR/db-$STAMP.sql.gz"      "${OFFSITE_REMOTE}:daily/" --no-traverse \
  && rclone copy "$BACKUP_DIR/uploads-$STAMP.tar.gz" "${OFFSITE_REMOTE}:daily/" --no-traverse; then
    rclone delete "${OFFSITE_REMOTE}:daily/" --min-age "${OFFSITE_KEEP_DAYS}d" || true
    echo "[$(date -Is)] off-site copy ok: $(rclone size "${OFFSITE_REMOTE}:daily/" 2>/dev/null | tr "\n" " ")"
  else
    echo "[$(date -Is)] OFF-SITE COPY FAILED" >&2
    exit 1
  fi
else
  echo "[$(date -Is)] off-site storage not set up yet (see docs/backup-offsite.md)"
fi
