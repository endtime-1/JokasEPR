#!/usr/bin/env bash
# Applies the egg sales dashboard as a patch (only the differences), after a verified backup.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin egg-dashboard || { echo "fetch failed"; exit 1; }
git diff f4eb039 a9b58dc > /tmp/egg-dashboard.patch
git apply --numstat /tmp/egg-dashboard.patch | cut -f3 > /tmp/egg-dashboard-files.txt
echo "files in patch: $(wc -l < /tmp/egg-dashboard-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/egg-dashboard.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/egg-dashboard-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/egg-dashboard-existing.txt; done < /tmp/egg-dashboard-files.txt
BK=/opt/jokas/backups/before-egg-dashboard-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/egg-dashboard-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/egg-dashboard-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/egg-dashboard.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
