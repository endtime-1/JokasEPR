#!/usr/bin/env bash
# Owner dashboard: remove the per-feed stock cards.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin feed-cards-1 || { echo "fetch failed"; exit 1; }
git diff 4742450 a73f785 -- apps packages > /tmp/feed-cards-1.patch
if ! git apply --check --whitespace=nowarn /tmp/feed-cards-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/feed-cards-1.patch | cut -f3 > /tmp/feed-cards-1-files.txt
echo "patch fits ($(wc -l < /tmp/feed-cards-1-files.txt) files)"
: > /tmp/feed-cards-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/feed-cards-1-existing.txt; done < /tmp/feed-cards-1-files.txt
BK=/opt/jokas/backups/before-feed-cards-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/feed-cards-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/feed-cards-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/feed-cards-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
