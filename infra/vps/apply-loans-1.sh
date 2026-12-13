#!/usr/bin/env bash
# Loans: adds 2 tables (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin loans-1 || { echo "fetch failed"; exit 1; }
git diff 7772d52 b8919bd -- apps packages > /tmp/loans-1.patch
if ! git apply --check --whitespace=nowarn /tmp/loans-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/loans-1.patch | cut -f3 > /tmp/loans-1-files.txt
echo "patch fits ($(wc -l < /tmp/loans-1-files.txt) files)"
: > /tmp/loans-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/loans-1-existing.txt; done < /tmp/loans-1-files.txt
BK=/opt/jokas/backups/before-loans-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/loans-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/loans-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/loans-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
