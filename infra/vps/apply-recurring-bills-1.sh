#!/usr/bin/env bash
# Recurring bills: adds 1 table and 2 columns on bills (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin recurring-bills-1 || { echo "fetch failed"; exit 1; }
git diff 0129507 4ac2ac4 -- apps packages > /tmp/recurring-bills-1.patch
if ! git apply --check --whitespace=nowarn /tmp/recurring-bills-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/recurring-bills-1.patch | cut -f3 > /tmp/recurring-bills-1-files.txt
echo "patch fits ($(wc -l < /tmp/recurring-bills-1-files.txt) files)"
: > /tmp/recurring-bills-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/recurring-bills-1-existing.txt; done < /tmp/recurring-bills-1-files.txt
BK=/opt/jokas/backups/before-recurring-bills-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/recurring-bills-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/recurring-bills-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/recurring-bills-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
