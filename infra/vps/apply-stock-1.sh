#!/usr/bin/env bash
# Store stock shown in finance, and the empty finance item list fixed.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin stock-1 || { echo "fetch failed"; exit 1; }
git diff f782a4b 4742450 -- apps packages > /tmp/stock-1.patch
if ! git apply --check --whitespace=nowarn /tmp/stock-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/stock-1.patch | cut -f3 > /tmp/stock-1-files.txt
echo "patch fits ($(wc -l < /tmp/stock-1-files.txt) files)"
: > /tmp/stock-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/stock-1-existing.txt; done < /tmp/stock-1-files.txt
BK=/opt/jokas/backups/before-stock-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/stock-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/stock-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/stock-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
