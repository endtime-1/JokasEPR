#!/usr/bin/env bash
# Phone app: bird recount by house, pen by pen (needs a new phone build; no server change).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin recount-2 || { echo "fetch failed"; exit 1; }
git diff e339529 f4540bb -- apps packages > /tmp/recount-2.patch
if ! git apply --check --whitespace=nowarn /tmp/recount-2.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/recount-2.patch | cut -f3 > /tmp/recount-2-files.txt
echo "patch fits ($(wc -l < /tmp/recount-2-files.txt) files)"
: > /tmp/recount-2-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/recount-2-existing.txt; done < /tmp/recount-2-files.txt
BK=/opt/jokas/backups/before-recount-2-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/recount-2-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/recount-2-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/recount-2.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
