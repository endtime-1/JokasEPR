#!/usr/bin/env bash
# Own-work approval rule with the Own Work Approver role, plus small ownership and CSV fixes.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin approvals-1 || { echo "fetch failed"; exit 1; }
git diff 2e4f3f5 3f02c8e -- apps packages > /tmp/approvals-1.patch
git apply --numstat /tmp/approvals-1.patch | cut -f3 > /tmp/approvals-1-files.txt
echo "files in patch: $(wc -l < /tmp/approvals-1-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/approvals-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/approvals-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/approvals-1-existing.txt; done < /tmp/approvals-1-files.txt
BK=/opt/jokas/backups/before-approvals-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/approvals-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/approvals-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/approvals-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
