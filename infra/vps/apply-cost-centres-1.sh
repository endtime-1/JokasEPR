#!/usr/bin/env bash
# Cost centres: adds 1 table and 1 column on 4 tables (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin cost-centres-1 || { echo "fetch failed"; exit 1; }
git diff 670d531 7772d52 -- apps packages > /tmp/cost-centres-1.patch
if ! git apply --check --whitespace=nowarn /tmp/cost-centres-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/cost-centres-1.patch | cut -f3 > /tmp/cost-centres-1-files.txt
echo "patch fits ($(wc -l < /tmp/cost-centres-1-files.txt) files)"
: > /tmp/cost-centres-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/cost-centres-1-existing.txt; done < /tmp/cost-centres-1-files.txt
BK=/opt/jokas/backups/before-cost-centres-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/cost-centres-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/cost-centres-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/cost-centres-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
