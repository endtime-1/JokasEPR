#!/usr/bin/env bash
# Receipts on staff claims: adds 1 column (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin claims-2 || { echo "fetch failed"; exit 1; }
git diff 4679774 d998e25 -- apps packages > /tmp/claims-2.patch
if ! git apply --check --whitespace=nowarn /tmp/claims-2.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/claims-2.patch | cut -f3 > /tmp/claims-2-files.txt
echo "patch fits ($(wc -l < /tmp/claims-2-files.txt) files)"
: > /tmp/claims-2-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/claims-2-existing.txt; done < /tmp/claims-2-files.txt
BK=/opt/jokas/backups/before-claims-2-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/claims-2-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/claims-2-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/claims-2.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
