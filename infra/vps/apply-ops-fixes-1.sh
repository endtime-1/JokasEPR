#!/usr/bin/env bash
# Ops fixes: notification text columns (migration), Next build workers setting. Server deploy.sh is changed by infra/vps/install-deploy-safe.js, not by this script.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin ops-fixes-1 || { echo "fetch failed"; exit 1; }
git diff d781c36 1308b81 -- apps packages > /tmp/ops-fixes-1.patch
if ! git apply --check --whitespace=nowarn /tmp/ops-fixes-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/ops-fixes-1.patch | cut -f3 > /tmp/ops-fixes-1-files.txt
echo "patch fits ($(wc -l < /tmp/ops-fixes-1-files.txt) files)"
: > /tmp/ops-fixes-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/ops-fixes-1-existing.txt; done < /tmp/ops-fixes-1-files.txt
BK=/opt/jokas/backups/before-ops-fixes-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/ops-fixes-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/ops-fixes-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/ops-fixes-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
