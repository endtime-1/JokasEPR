#!/usr/bin/env bash
# Prepayments and accruals: adds 2 tables (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin deferrals-1 || { echo "fetch failed"; exit 1; }
git diff f5e27d9 670d531 -- apps packages > /tmp/deferrals-1.patch
if ! git apply --check --whitespace=nowarn /tmp/deferrals-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/deferrals-1.patch | cut -f3 > /tmp/deferrals-1-files.txt
echo "patch fits ($(wc -l < /tmp/deferrals-1-files.txt) files)"
: > /tmp/deferrals-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/deferrals-1-existing.txt; done < /tmp/deferrals-1-files.txt
BK=/opt/jokas/backups/before-deferrals-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/deferrals-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/deferrals-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/deferrals-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
