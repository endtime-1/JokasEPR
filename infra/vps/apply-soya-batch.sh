#!/usr/bin/env bash
# Applies the soya production-record form change as a patch (only the differences), after a verified backup.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin soya-batch || { echo "fetch failed"; exit 1; }
git diff 987aab7 758f0fd > /tmp/soya-batch.patch
git apply --numstat /tmp/soya-batch.patch | cut -f3 > /tmp/soya-batch-files.txt
echo "files in patch: $(wc -l < /tmp/soya-batch-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/soya-batch.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/soya-batch-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/soya-batch-existing.txt; done < /tmp/soya-batch-files.txt
BK=/opt/jokas/backups/before-soya-batch-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/soya-batch-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/soya-batch-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/soya-batch.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
