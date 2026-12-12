#!/usr/bin/env bash
# Composite tax codes and withholding tax (adds columns to three tables).
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin composite-wht-1 || { echo "fetch failed"; exit 1; }
git diff 9483e1b 902a68c -- apps packages > /tmp/composite-wht-1.patch
if ! git apply --check --whitespace=nowarn /tmp/composite-wht-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/composite-wht-1.patch | cut -f3 > /tmp/composite-wht-1-files.txt
echo "patch fits ($(wc -l < /tmp/composite-wht-1-files.txt) files)"
: > /tmp/composite-wht-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/composite-wht-1-existing.txt; done < /tmp/composite-wht-1-files.txt
BK=/opt/jokas/backups/before-composite-wht-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/composite-wht-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/composite-wht-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/composite-wht-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
