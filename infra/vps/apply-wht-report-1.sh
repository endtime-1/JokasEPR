#!/usr/bin/env bash
# Withholding tax report (read-only, no database change).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin wht-report-1 || { echo "fetch failed"; exit 1; }
git diff 3393ac0 56b3241 -- apps packages > /tmp/wht-report-1.patch
if ! git apply --check --whitespace=nowarn /tmp/wht-report-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/wht-report-1.patch | cut -f3 > /tmp/wht-report-1-files.txt
echo "patch fits ($(wc -l < /tmp/wht-report-1-files.txt) files)"
: > /tmp/wht-report-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/wht-report-1-existing.txt; done < /tmp/wht-report-1-files.txt
BK=/opt/jokas/backups/before-wht-report-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/wht-report-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/wht-report-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/wht-report-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
