#!/usr/bin/env bash
# Customer portal link: adds 2 columns on contacts (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin portal-1 || { echo "fetch failed"; exit 1; }
git diff de49c06 0129507 -- apps packages > /tmp/portal-1.patch
if ! git apply --check --whitespace=nowarn /tmp/portal-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/portal-1.patch | cut -f3 > /tmp/portal-1-files.txt
echo "patch fits ($(wc -l < /tmp/portal-1-files.txt) files)"
: > /tmp/portal-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/portal-1-existing.txt; done < /tmp/portal-1-files.txt
BK=/opt/jokas/backups/before-portal-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/portal-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/portal-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/portal-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
