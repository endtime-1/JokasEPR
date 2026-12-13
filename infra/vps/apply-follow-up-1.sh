#!/usr/bin/env bash
# Receivables follow-up list: who to chase, with a call and promise log. Adds one new table (the deploy creates it).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin follow-up-1 || { echo "fetch failed"; exit 1; }
git diff 8fe9080 606fb39 -- apps packages > /tmp/follow-up-1.patch
if ! git apply --check --whitespace=nowarn /tmp/follow-up-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/follow-up-1.patch | cut -f3 > /tmp/follow-up-1-files.txt
echo "patch fits ($(wc -l < /tmp/follow-up-1-files.txt) files)"
: > /tmp/follow-up-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/follow-up-1-existing.txt; done < /tmp/follow-up-1-files.txt
BK=/opt/jokas/backups/before-follow-up-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/follow-up-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/follow-up-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/follow-up-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
