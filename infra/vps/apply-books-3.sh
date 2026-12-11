#!/usr/bin/env bash
# Reports for every module, and download of only the filtered sheet.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin books-3 || { echo "fetch failed"; exit 1; }
git diff ab02591 e14634f -- apps packages > /tmp/books-3.patch
if ! git apply --check --whitespace=nowarn /tmp/books-3.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/books-3.patch | cut -f3 > /tmp/books-3-files.txt
echo "patch fits ($(wc -l < /tmp/books-3-files.txt) files)"
: > /tmp/books-3-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/books-3-existing.txt; done < /tmp/books-3-files.txt
BK=/opt/jokas/backups/before-books-3-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/books-3-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/books-3-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/books-3.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
