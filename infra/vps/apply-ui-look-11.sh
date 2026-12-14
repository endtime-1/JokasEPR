#!/usr/bin/env bash
# Home page: recent activity card (no database change).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin ui-look-11 || { echo "fetch failed"; exit 1; }
git diff c52a7aa fc67e5b -- apps packages > /tmp/ui-look-11.patch
if ! git apply --check --whitespace=nowarn /tmp/ui-look-11.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/ui-look-11.patch | cut -f3 > /tmp/ui-look-11-files.txt
echo "patch fits ($(wc -l < /tmp/ui-look-11-files.txt) files)"
: > /tmp/ui-look-11-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/ui-look-11-existing.txt; done < /tmp/ui-look-11-files.txt
BK=/opt/jokas/backups/before-ui-look-11-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/ui-look-11-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/ui-look-11-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/ui-look-11.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
