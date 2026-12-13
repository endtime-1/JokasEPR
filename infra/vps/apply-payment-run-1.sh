#!/usr/bin/env bash
# Supplier payment runs: adds 1 table (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin payment-run-1 || { echo "fetch failed"; exit 1; }
git diff 4ac2ac4 884cddc -- apps packages > /tmp/payment-run-1.patch
if ! git apply --check --whitespace=nowarn /tmp/payment-run-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/payment-run-1.patch | cut -f3 > /tmp/payment-run-1-files.txt
echo "patch fits ($(wc -l < /tmp/payment-run-1-files.txt) files)"
: > /tmp/payment-run-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/payment-run-1-existing.txt; done < /tmp/payment-run-1-files.txt
BK=/opt/jokas/backups/before-payment-run-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/payment-run-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/payment-run-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/payment-run-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
