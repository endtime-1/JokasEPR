#!/usr/bin/env bash
# Applies the period-filter / inventory-dashboard change as a patch (only the differences), after a verified backup.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin feed-alert || { echo "fetch failed"; exit 1; }
git diff 57a4da2 054eaa2 > /tmp/feed-alert.patch
git apply --numstat /tmp/feed-alert.patch | cut -f3 > /tmp/feed-alert-files.txt
echo "files in patch: $(wc -l < /tmp/feed-alert-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/feed-alert.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/feed-alert-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/feed-alert-existing.txt; done < /tmp/feed-alert-files.txt
BK=/opt/jokas/backups/before-feed-alert-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/feed-alert-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/feed-alert-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/feed-alert.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
