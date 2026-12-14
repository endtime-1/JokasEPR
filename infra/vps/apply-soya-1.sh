#!/usr/bin/env bash
# Soya: automatic 12.75% oil on every processing run, and close-and-open-fresh soya stock (history kept). No database change.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin soya-1 || { echo "fetch failed"; exit 1; }
git diff 606fb39 70d649e -- apps packages > /tmp/soya-1.patch
if ! git apply --check --whitespace=nowarn /tmp/soya-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/soya-1.patch | cut -f3 > /tmp/soya-1-files.txt
echo "patch fits ($(wc -l < /tmp/soya-1-files.txt) files)"
: > /tmp/soya-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/soya-1-existing.txt; done < /tmp/soya-1-files.txt
BK=/opt/jokas/backups/before-soya-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/soya-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/soya-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/soya-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
