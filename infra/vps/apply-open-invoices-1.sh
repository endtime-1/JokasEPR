#!/usr/bin/env bash
# Import open invoices and bills one by one (no database change).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin open-invoices-1 || { echo "fetch failed"; exit 1; }
git diff a5c0f22 d0e6f6f -- apps packages > /tmp/open-invoices-1.patch
if ! git apply --check --whitespace=nowarn /tmp/open-invoices-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/open-invoices-1.patch | cut -f3 > /tmp/open-invoices-1-files.txt
echo "patch fits ($(wc -l < /tmp/open-invoices-1-files.txt) files)"
: > /tmp/open-invoices-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/open-invoices-1-existing.txt; done < /tmp/open-invoices-1-files.txt
BK=/opt/jokas/backups/before-open-invoices-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/open-invoices-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/open-invoices-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/open-invoices-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
