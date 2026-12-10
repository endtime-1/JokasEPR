#!/usr/bin/env bash
# Egg sellers keep the recording page; the dashboard is for owner-level accounts. Includes the dashboard if it is not there yet.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin egg-roles || { echo "fetch failed"; exit 1; }
FROM=f4eb039; [ -f apps/api/src/modules/egg-sales/egg-sales.dashboard.ts ] && FROM=a9b58dc
git diff $FROM b39b373 -- apps packages > /tmp/egg-roles.patch
git apply --numstat /tmp/egg-roles.patch | cut -f3 > /tmp/egg-roles-files.txt
echo "files in patch: $(wc -l < /tmp/egg-roles-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/egg-roles.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/egg-roles-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/egg-roles-existing.txt; done < /tmp/egg-roles-files.txt
BK=/opt/jokas/backups/before-egg-roles-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/egg-roles-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/egg-roles-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/egg-roles.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
