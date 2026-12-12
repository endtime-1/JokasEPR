#!/usr/bin/env bash
# Multi-currency: foreign invoices/bills, rates, exchange gain/loss, revaluation. Adds tables, columns and 4 triggers (migration runs in deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin multi-currency-1 || { echo "fetch failed"; exit 1; }
git diff dea0bcc 3393ac0 -- apps packages > /tmp/multi-currency-1.patch
if ! git apply --check --whitespace=nowarn /tmp/multi-currency-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/multi-currency-1.patch | cut -f3 > /tmp/multi-currency-1-files.txt
echo "patch fits ($(wc -l < /tmp/multi-currency-1-files.txt) files)"
: > /tmp/multi-currency-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/multi-currency-1-existing.txt; done < /tmp/multi-currency-1-files.txt
BK=/opt/jokas/backups/before-multi-currency-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/multi-currency-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/multi-currency-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/multi-currency-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
