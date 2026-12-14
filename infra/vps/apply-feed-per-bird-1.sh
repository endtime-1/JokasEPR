#!/usr/bin/env bash
# Owner dashboard: average feed per bird per day (no database change).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin feed-per-bird-1 || { echo "fetch failed"; exit 1; }
git diff eb91782 3a8f4ef -- apps packages > /tmp/feed-per-bird-1.patch
if ! git apply --check --whitespace=nowarn /tmp/feed-per-bird-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/feed-per-bird-1.patch | cut -f3 > /tmp/feed-per-bird-1-files.txt
echo "patch fits ($(wc -l < /tmp/feed-per-bird-1-files.txt) files)"
: > /tmp/feed-per-bird-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/feed-per-bird-1-existing.txt; done < /tmp/feed-per-bird-1-files.txt
BK=/opt/jokas/backups/before-feed-per-bird-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/feed-per-bird-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/feed-per-bird-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/feed-per-bird-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
