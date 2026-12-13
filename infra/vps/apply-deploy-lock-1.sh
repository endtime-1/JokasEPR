#!/usr/bin/env bash
# Deploy script: one deploy at a time (no restart needed; takes effect on the next deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin deploy-lock-1 || { echo "fetch failed"; exit 1; }
git diff b4fae89 7d288f4 -- infra/vps/deploy.sh > /tmp/deploy-lock-1.patch
if ! git apply --check --whitespace=nowarn /tmp/deploy-lock-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/deploy-lock-1.patch | cut -f3 > /tmp/deploy-lock-1-files.txt
echo "patch fits ($(wc -l < /tmp/deploy-lock-1-files.txt) files)"
: > /tmp/deploy-lock-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/deploy-lock-1-existing.txt; done < /tmp/deploy-lock-1-files.txt
BK=/opt/jokas/backups/before-deploy-lock-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/deploy-lock-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/deploy-lock-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/deploy-lock-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
