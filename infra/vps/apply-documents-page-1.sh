#!/usr/bin/env bash
# Documents page: no database change.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin documents-page-1 || { echo "fetch failed"; exit 1; }
git diff ede6d23 d17c288 -- apps packages > /tmp/documents-page-1.patch
if ! git apply --check --whitespace=nowarn /tmp/documents-page-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/documents-page-1.patch | cut -f3 > /tmp/documents-page-1-files.txt
echo "patch fits ($(wc -l < /tmp/documents-page-1-files.txt) files)"
: > /tmp/documents-page-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/documents-page-1-existing.txt; done < /tmp/documents-page-1-files.txt
BK=/opt/jokas/backups/before-documents-page-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/documents-page-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/documents-page-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/documents-page-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
