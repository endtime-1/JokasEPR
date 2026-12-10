#!/usr/bin/env bash
# Rebuilds the server's tracked source files after the whole-tree overwrite of 2026-12-10.
# Plain files come from branch server-restore; the four files changed by server commit b8ed497
# are merged three ways so the feed-bag fix is kept. Run as deploy. Changes nothing but source files.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin server-restore || { echo "fetch failed"; exit 1; }
R=FETCH_HEAD; BASE=6f68747; SRV=b8ed497; PREV=5ca82d9
BK=/opt/jokas/backups/before-restore-$(date +%F-%H%M).tgz
git diff --name-only $PREV $R > /tmp/restore-plain.txt
git diff --name-only $BASE $SRV > /tmp/restore-srv.txt
cat /tmp/restore-plain.txt /tmp/restore-srv.txt | grep -v "^infra/vps/restore-tracked.sh$" | sort -u > /tmp/restore-all.txt
: > /tmp/restore-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/restore-existing.txt; done < /tmp/restore-all.txt
tar czf "$BK" -T /tmp/restore-existing.txt || { echo "BACKUP FAILED - stopping"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/restore-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE files) - stopping"; exit 1; }
echo "backup ok: $BK ($NB files)"
while IFS= read -r f; do
  if grep -qxF "$f" /tmp/restore-srv.txt; then
    git show "$BASE:$f" > /tmp/m-base; git show "$SRV:$f" > /tmp/m-ours; git show "$R:$f" > /tmp/m-theirs
    if git merge-file -p /tmp/m-ours /tmp/m-base /tmp/m-theirs > /tmp/m-out; then c=0; else c=$?; fi
    cp /tmp/m-out "$f"; echo "merged  ($c conflicts): $f"
  else
    git show "$R:$f" > "$f"; echo "restored: $f"
  fi
done < /tmp/restore-all.txt
echo "--- conflict markers left:"; grep -l '^<<<<<<<' $(cat /tmp/restore-all.txt | tr '\n' ' ') 2>/dev/null || echo none
echo "done. Next: run the deploy (it builds first and only swaps in if the build passes)."
