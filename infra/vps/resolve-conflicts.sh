#!/usr/bin/env bash
# Resolves the 4 merge conflicts left by restore-tracked.sh by keeping the "theirs" side (the PC copy).
set -u
cd /opt/jokas/app || exit 1
for f in apps/api/src/modules/sales/sales.service.ts apps/web/components/feed-mill-dashboard.tsx; do
  cp "$f" "/opt/jokas/backups/conflict-$(basename "$f").bak"
  awk '/^<<<<<<< /{skip=1; next} /^=======/{ if (skip==1) { skip=0; next } } /^>>>>>>> /{next} skip!=1{print}' "$f" > /tmp/resolved.tmp && cp /tmp/resolved.tmp "$f"
  echo "$f: markers left = $(grep -c -E '^(<<<<<<<|>>>>>>>)' "$f")"
done
echo "bag fix present in sales.service.ts: $(grep -c 'consumeFinishedFeedStockTx' apps/api/src/modules/sales/sales.service.ts) mentions"
echo "done"
