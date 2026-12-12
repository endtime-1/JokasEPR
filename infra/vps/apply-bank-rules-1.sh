#!/usr/bin/env bash
# Bank rules: suggest and post statement lines by saved rules (adds one table).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin bank-rules-1 || { echo "fetch failed"; exit 1; }
git diff a73f785 9483e1b -- apps packages > /tmp/bank-rules-1.patch
if ! git apply --check --whitespace=nowarn /tmp/bank-rules-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/bank-rules-1.patch | cut -f3 > /tmp/bank-rules-1-files.txt
echo "patch fits ($(wc -l < /tmp/bank-rules-1-files.txt) files)"
: > /tmp/bank-rules-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/bank-rules-1-existing.txt; done < /tmp/bank-rules-1-files.txt
BK=/opt/jokas/backups/before-bank-rules-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/bank-rules-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/bank-rules-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/bank-rules-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
