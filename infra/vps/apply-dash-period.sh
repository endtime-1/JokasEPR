#!/usr/bin/env bash
# Applies the period-filter / inventory-dashboard change as a patch (only the differences), after a verified backup.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin dash-period || { echo "fetch failed"; exit 1; }
git diff 0783ec6 921adb0 > /tmp/dash-period.patch
git apply --numstat /tmp/dash-period.patch | cut -f3 > /tmp/dash-period-files.txt
echo "files in patch: $(wc -l < /tmp/dash-period-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/dash-period.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/dash-period-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/dash-period-existing.txt; done < /tmp/dash-period-files.txt
BK=/opt/jokas/backups/before-dash-period-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/dash-period-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/dash-period-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/dash-period.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
