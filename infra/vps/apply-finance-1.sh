#!/usr/bin/env bash
# Statements and setup check in the Finance report, and two broken finance links.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin finance-1 || { echo "fetch failed"; exit 1; }
git diff 5b6f8b2 64d91e4 -- apps packages > /tmp/finance-1.patch
if ! git apply --check --whitespace=nowarn /tmp/finance-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/finance-1.patch | cut -f3 > /tmp/finance-1-files.txt
echo "patch fits ($(wc -l < /tmp/finance-1-files.txt) files)"
: > /tmp/finance-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/finance-1-existing.txt; done < /tmp/finance-1-files.txt
BK=/opt/jokas/backups/before-finance-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/finance-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/finance-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/finance-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
