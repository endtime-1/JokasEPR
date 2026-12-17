#!/usr/bin/env bash
# Report and letter design: no database change.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin report-documents-1 || { echo "fetch failed"; exit 1; }
git diff 8f20707 9fe0790 -- apps packages > /tmp/report-documents-1.patch
if ! git apply --check --whitespace=nowarn /tmp/report-documents-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/report-documents-1.patch | cut -f3 > /tmp/report-documents-1-files.txt
echo "patch fits ($(wc -l < /tmp/report-documents-1-files.txt) files)"
: > /tmp/report-documents-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/report-documents-1-existing.txt; done < /tmp/report-documents-1-files.txt
BK=/opt/jokas/backups/before-report-documents-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/report-documents-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/report-documents-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/report-documents-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
