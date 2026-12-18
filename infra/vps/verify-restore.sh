#!/usr/bin/env bash
# ============================================================================
# Jokas ERP - prove that the newest backup can really be restored.
# ----------------------------------------------------------------------------
# Run as root on the VPS (needs the database root account):
#     bash /tmp/verify-restore.sh
#
# What it does, in order:
#   1. Takes the newest database backup in /opt/jokas/backups and checks the file is a complete gzip.
#   2. Makes sure there is room on the disk for a second copy of the data.
#   3. Restores it into a SPARE database called jokas_erp_restoretest. The live database
#      (jokas_erp) is only ever READ here: row counts and trigger counts, nothing else.
#   4. Compares row counts of the main tables between the restore and the live database.
#   5. Deletes the spare database again, whatever happens.
#
# It never writes to, drops or changes jokas_erp. Safe to run at any time of day.
# ============================================================================
set -uo pipefail

LIVE="jokas_erp"
SCRATCH="jokas_erp_restoretest"
BACKUPS="/opt/jokas/backups"

fail() { echo; echo "RESTORE TEST FAILED: $*"; exit 1; }

[ "$(id -u)" = "0" ] || fail "run this as root (it needs the database root account)."
command -v mariadb >/dev/null || fail "the mariadb client is not installed."
[ "$SCRATCH" != "$LIVE" ] || fail "the spare database must not be the live one."

drop_scratch() { mariadb -e "DROP DATABASE IF EXISTS \`$SCRATCH\`;" >/dev/null 2>&1; }
trap drop_scratch EXIT

FILE="$(ls -t "$BACKUPS"/db-*.sql.gz 2>/dev/null | head -n 1)"
[ -n "$FILE" ] || fail "no database backup found in $BACKUPS."
echo "Newest backup: $FILE"
echo "Made on:       $(date -r "$FILE" '+%Y-%m-%d %H:%M')  ($(( ( $(date +%s) - $(stat -c %Y "$FILE") ) / 3600 )) hours ago)"

BYTES="$(stat -c %s "$FILE")"
[ "$BYTES" -gt 100000 ] || fail "the backup is only $BYTES bytes, which is too small to be a real dump."
gzip -t "$FILE" || fail "the backup file is damaged (gzip test failed)."
echo "File check:    OK ($(du -h "$FILE" | cut -f1), complete gzip)"

# Room for the restored copy: the dump expands roughly 6x on disk.
NEED_KB=$(( BYTES / 1024 * 6 ))
FREE_KB="$(df --output=avail -k /var/lib/mysql 2>/dev/null | tail -n 1 | tr -d ' ')"
[ -n "$FREE_KB" ] || FREE_KB="$(df --output=avail -k / | tail -n 1 | tr -d ' ')"
[ "$FREE_KB" -gt "$NEED_KB" ] || fail "not enough free disk space for a test copy (need ~$((NEED_KB/1024)) MB, have $((FREE_KB/1024)) MB)."
echo "Disk space:    OK ($((FREE_KB/1024)) MB free, ~$((NEED_KB/1024)) MB needed)"

drop_scratch
mariadb -e "CREATE DATABASE \`$SCRATCH\` CHARACTER SET utf8mb4;" || fail "could not create the spare database."
echo "Restoring into the spare database (this takes a moment)..."
START="$(date +%s)"
gunzip -c "$FILE" | mariadb "$SCRATCH" || fail "the restore itself reported an error."
echo "Restore:       OK ($(( $(date +%s) - START )) seconds)"

count() { mariadb -N -B -e "SELECT COUNT(*) FROM \`$1\`.\`$2\`;" 2>/dev/null; }

echo
printf "%-26s %12s %12s   %s\n" "table" "live now" "restored" "result"
BAD=0
for T in User Employee Customer Product SalesOrder Invoice Payment EggProductionRecord FeedConsumptionRecord StockMovement AuditLog fin_contacts fin_invoices fin_bills fin_receipts fin_journal_entries fin_journal_lines fin_audit_logs; do
  L="$(count "$LIVE" "$T")"; R="$(count "$SCRATCH" "$T")"
  if [ -z "$R" ]; then RES="MISSING in restore"; BAD=1
  elif [ -z "$L" ]; then RES="(not in live)"
  elif [ "$R" -gt "$L" ]; then RES="more than live now (rows removed since the backup)"
  elif [ "$L" -gt 0 ] && [ "$R" -eq 0 ]; then RES="EMPTY in restore"; BAD=1
  elif [ $(( L - R )) -gt 20 ] && [ $(( (L - R) * 100 )) -gt $(( L * 5 )) ]; then RES="trails live by over 5% (and over 20 rows)"; BAD=1
  else RES="ok"; fi
  printf "%-26s %12s %12s   %s\n" "$T" "${L:--}" "${R:--}" "$RES"
done

TL="$(mariadb -N -B -e "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='$LIVE';")"
TR="$(mariadb -N -B -e "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='$SCRATCH';")"
echo
echo "Safety triggers: live $TL, restored $TR"
[ "$TL" = "$TR" ] || { echo "  The restore has a different number of triggers than the live database."; BAD=1; }

echo
if [ "$BAD" = "0" ]; then
  echo "RESTORE TEST PASSED: the newest backup restores completely and matches the live database."
  exit 0
fi
fail "something above does not match. Read the table and the lines above, and send them to be checked."
