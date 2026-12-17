#!/usr/bin/env bash
# Payroll cost centres: adds one column (migration runs in the deploy).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin payroll-cost-centre-1 || { echo "fetch failed"; exit 1; }
git diff be92587 4fae527 -- apps packages > /tmp/payroll-cost-centre-1.patch
if ! git apply --check --whitespace=nowarn /tmp/payroll-cost-centre-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/payroll-cost-centre-1.patch | cut -f3 > /tmp/payroll-cost-centre-1-files.txt
echo "patch fits ($(wc -l < /tmp/payroll-cost-centre-1-files.txt) files)"
: > /tmp/payroll-cost-centre-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/payroll-cost-centre-1-existing.txt; done < /tmp/payroll-cost-centre-1-files.txt
BK=/opt/jokas/backups/before-payroll-cost-centre-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/payroll-cost-centre-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/payroll-cost-centre-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/payroll-cost-centre-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
