#!/usr/bin/env bash
# Two-step sign-in with an authenticator app (adds 5 columns to User).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin two-factor-1 || { echo "fetch failed"; exit 1; }
git diff 0482163 5469f5f -- apps packages > /tmp/two-factor-1.patch
if ! git apply --check --whitespace=nowarn /tmp/two-factor-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/two-factor-1.patch | cut -f3 > /tmp/two-factor-1-files.txt
echo "patch fits ($(wc -l < /tmp/two-factor-1-files.txt) files)"
: > /tmp/two-factor-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/two-factor-1-existing.txt; done < /tmp/two-factor-1-files.txt
BK=/opt/jokas/backups/before-two-factor-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/two-factor-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/two-factor-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/two-factor-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
