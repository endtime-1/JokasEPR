#!/usr/bin/env bash
# One finance, old reports removed, leaner executive dashboard.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin cleanup-1 || { echo "fetch failed"; exit 1; }
git diff e14634f c42dc6a -- apps packages > /tmp/cleanup-1.patch
if ! git apply --check --whitespace=nowarn /tmp/cleanup-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/cleanup-1.patch | cut -f3 > /tmp/cleanup-1-files.txt
echo "patch fits ($(wc -l < /tmp/cleanup-1-files.txt) files)"
: > /tmp/cleanup-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/cleanup-1-existing.txt; done < /tmp/cleanup-1-files.txt
BK=/opt/jokas/backups/before-cleanup-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/cleanup-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/cleanup-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/cleanup-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
