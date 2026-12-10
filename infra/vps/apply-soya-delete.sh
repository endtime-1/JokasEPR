#!/usr/bin/env bash
# Fix: deleting a soya batch or transfer keeps stock lots matching stock on hand.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin soya-delete || { echo "fetch failed"; exit 1; }
git diff 9411b33 cfe602b -- apps packages > /tmp/soya-delete.patch
git apply --numstat /tmp/soya-delete.patch | cut -f3 > /tmp/soya-delete-files.txt
echo "files in patch: $(wc -l < /tmp/soya-delete-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/soya-delete.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/soya-delete-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/soya-delete-existing.txt; done < /tmp/soya-delete-files.txt
BK=/opt/jokas/backups/before-soya-delete-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/soya-delete-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/soya-delete-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/soya-delete.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
