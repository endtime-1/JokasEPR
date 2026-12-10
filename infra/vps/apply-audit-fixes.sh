#!/usr/bin/env bash
# Fixes: account takeover, mobile sync gap, egg corrections, direct feed sale units.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin audit-fixes || { echo "fetch failed"; exit 1; }
git diff 8458bfc a49fca0 -- apps packages > /tmp/audit-fixes.patch
git apply --numstat /tmp/audit-fixes.patch | cut -f3 > /tmp/audit-fixes-files.txt
echo "files in patch: $(wc -l < /tmp/audit-fixes-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/audit-fixes.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/audit-fixes-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/audit-fixes-existing.txt; done < /tmp/audit-fixes-files.txt
BK=/opt/jokas/backups/before-audit-fixes-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/audit-fixes-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/audit-fixes-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/audit-fixes.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
