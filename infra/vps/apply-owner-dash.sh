#!/usr/bin/env bash
# Owner layout for the executive dashboard Poultry section.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin owner-dash || { echo "fetch failed"; exit 1; }
git diff e060e2e 0c06d22 -- apps packages > /tmp/owner-dash.patch
git apply --numstat /tmp/owner-dash.patch | cut -f3 > /tmp/owner-dash-files.txt
echo "files in patch: $(wc -l < /tmp/owner-dash-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/owner-dash.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/owner-dash-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/owner-dash-existing.txt; done < /tmp/owner-dash-files.txt
BK=/opt/jokas/backups/before-owner-dash-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/owner-dash-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/owner-dash-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/owner-dash.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
