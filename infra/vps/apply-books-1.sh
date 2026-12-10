#!/usr/bin/env bash
# Dashboard layout and spreadsheet reports. Works from any earlier dashboard state.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin books-1 || { echo "fetch failed"; exit 1; }
git diff 6347177 91d387f -- apps packages > /tmp/books-1.patch
for BASE in cdffd79 0c06d22; do git apply --check --whitespace=nowarn /tmp/books-1.patch 2>/dev/null || git diff $BASE 91d387f -- apps packages > /tmp/books-1.patch; done
if ! git apply --check --whitespace=nowarn /tmp/books-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/books-1.patch | cut -f3 > /tmp/books-1-files.txt
echo "patch fits ($(wc -l < /tmp/books-1-files.txt) files)"
: > /tmp/books-1-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/books-1-existing.txt; done < /tmp/books-1-files.txt
BK=/opt/jokas/backups/before-books-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/books-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/books-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/books-1.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
