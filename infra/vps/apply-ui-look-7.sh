#!/usr/bin/env bash
# Forms: quotes, journals, settings (web only, no database change).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin ui-look-7 || { echo "fetch failed"; exit 1; }
git diff 1c5fcaf 719b2c9 -- apps packages > /tmp/ui-look-7.patch
if ! git apply --check --whitespace=nowarn /tmp/ui-look-7.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/ui-look-7.patch | cut -f3 > /tmp/ui-look-7-files.txt
echo "patch fits ($(wc -l < /tmp/ui-look-7-files.txt) files)"
: > /tmp/ui-look-7-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/ui-look-7-existing.txt; done < /tmp/ui-look-7-files.txt
BK=/opt/jokas/backups/before-ui-look-7-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/ui-look-7-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/ui-look-7-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/ui-look-7.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
