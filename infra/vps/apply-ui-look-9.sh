#!/usr/bin/env bash
# Dark-mode chips and banners, last fixed colours (styles only, no database change).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin ui-look-9 || { echo "fetch failed"; exit 1; }
git diff 185801d 8fe9080 -- apps packages > /tmp/ui-look-9.patch
if ! git apply --check --whitespace=nowarn /tmp/ui-look-9.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/ui-look-9.patch | cut -f3 > /tmp/ui-look-9-files.txt
echo "patch fits ($(wc -l < /tmp/ui-look-9-files.txt) files)"
: > /tmp/ui-look-9-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/ui-look-9-existing.txt; done < /tmp/ui-look-9-files.txt
BK=/opt/jokas/backups/before-ui-look-9-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/ui-look-9-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/ui-look-9-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/ui-look-9.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
