#!/usr/bin/env bash
# Payroll: bonus, tax-free allowances, pension and optional tax rules (adds columns).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin payroll-extras-1 || { echo "fetch failed"; exit 1; }
git diff 902a68c 0482163 -- apps packages > /tmp/payroll-extras-1.patch
if ! git apply --check --whitespace=nowarn /tmp/payroll-extras-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/payroll-extras-1.patch | cut -f3 > /tmp/payroll-extras-1-files.txt
echo "patch fits ($(wc -l < /tmp/payroll-extras-1-files.txt) files)"
: > /tmp/payroll-extras-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/payroll-extras-1-existing.txt; done < /tmp/payroll-extras-1-files.txt
BK=/opt/jokas/backups/before-payroll-extras-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/payroll-extras-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/payroll-extras-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/payroll-extras-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
