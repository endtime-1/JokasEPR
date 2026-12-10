#!/usr/bin/env bash
# Owner dashboard: Filter, calendars, feed and soya lines. Works whether or not owner-dash2 was applied.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin owner-dash3 || { echo "fetch failed"; exit 1; }
git diff cdffd79 6347177 -- apps packages > /tmp/owner-dash3.patch
if ! git apply --check --whitespace=nowarn /tmp/owner-dash3.patch 2>/dev/null; then git diff 0c06d22 6347177 -- apps packages > /tmp/owner-dash3.patch; fi
if ! git apply --check --whitespace=nowarn /tmp/owner-dash3.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/owner-dash3.patch | cut -f3 > /tmp/owner-dash3-files.txt
echo "patch fits ($(wc -l < /tmp/owner-dash3-files.txt) files)"
: > /tmp/owner-dash3-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/owner-dash3-existing.txt; done < /tmp/owner-dash3-files.txt
BK=/opt/jokas/backups/before-owner-dash3-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/owner-dash3-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/owner-dash3-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/owner-dash3.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
