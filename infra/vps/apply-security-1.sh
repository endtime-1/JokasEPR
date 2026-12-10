#!/usr/bin/env bash
# Security fixes: report access, finance accounts, role names, account lock, self check-in.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin security-1 || { echo "fetch failed"; exit 1; }
git diff 92940d4 f6dae1f -- apps packages > /tmp/security-1.patch
git apply --numstat /tmp/security-1.patch | cut -f3 > /tmp/security-1-files.txt
echo "files in patch: $(wc -l < /tmp/security-1-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/security-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/security-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/security-1-existing.txt; done < /tmp/security-1-files.txt
BK=/opt/jokas/backups/before-security-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/security-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/security-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/security-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
