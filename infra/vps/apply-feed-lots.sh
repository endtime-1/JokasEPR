#!/usr/bin/env bash
# Fix: mill transfers and direct feed sales come off the stock lots.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin feed-lots || { echo "fetch failed"; exit 1; }
git diff 776af9c 8de3af5 -- apps packages > /tmp/feed-lots.patch
git apply --numstat /tmp/feed-lots.patch | cut -f3 > /tmp/feed-lots-files.txt
echo "files in patch: $(wc -l < /tmp/feed-lots-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/feed-lots.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/feed-lots-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/feed-lots-existing.txt; done < /tmp/feed-lots-files.txt
BK=/opt/jokas/backups/before-feed-lots-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/feed-lots-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/feed-lots-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/feed-lots.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
