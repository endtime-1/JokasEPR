#!/usr/bin/env bash
# Fix: the reports module pointed at the egg analysis, which this server does not have.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin books-2 || { echo "fetch failed"; exit 1; }
git diff 91d387f af21067 -- apps packages > /tmp/books-2.patch
if ! git apply --check --whitespace=nowarn /tmp/books-2.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/books-2.patch | cut -f3 > /tmp/books-2-files.txt
echo "patch fits ($(wc -l < /tmp/books-2-files.txt) files)"
: > /tmp/books-2-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/books-2-existing.txt; done < /tmp/books-2-files.txt
BK=/opt/jokas/backups/before-books-2-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/books-2-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/books-2-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/books-2.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
