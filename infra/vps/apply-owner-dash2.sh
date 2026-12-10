#!/usr/bin/env bash
# Owner dashboard: four boxes a line and laying percentage.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin owner-dash2 || { echo "fetch failed"; exit 1; }
git diff 0c06d22 cdffd79 -- apps packages > /tmp/owner-dash2.patch
git apply --numstat /tmp/owner-dash2.patch | cut -f3 > /tmp/owner-dash2-files.txt
echo "files in patch: $(wc -l < /tmp/owner-dash2-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/owner-dash2.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/owner-dash2-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/owner-dash2-existing.txt; done < /tmp/owner-dash2-files.txt
BK=/opt/jokas/backups/before-owner-dash2-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/owner-dash2-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/owner-dash2-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/owner-dash2.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
