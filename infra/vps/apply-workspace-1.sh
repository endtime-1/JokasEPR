#!/usr/bin/env bash
# Report workspace: open a report as a spreadsheet, edit, save and download.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin workspace-1 || { echo "fetch failed"; exit 1; }
[ ! -f apps/web/components/report-navigator.tsx ] || { echo "cleanup-1 is not applied yet - apply it first. Nothing changed"; exit 1; }
grep -q "^allowBuilds:" pnpm-workspace.yaml || { echo "pnpm-workspace.yaml is not as expected - nothing changed"; exit 1; }
git diff c42dc6a 5b6f8b2 -- apps packages ':!apps/web/package.json' ':!packages/db/prisma/schema.prisma' > /tmp/workspace-1.patch
if ! git apply --check --whitespace=nowarn /tmp/workspace-1.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
git apply --numstat /tmp/workspace-1.patch | cut -f3 > /tmp/workspace-1-files.txt
echo "patch fits ($(wc -l < /tmp/workspace-1-files.txt) files)"
: > /tmp/workspace-1-existing.txt
: > /tmp/workspace-1-new.txt
while IFS= read -r f; do if [ -f "$f" ]; then echo "$f" >> /tmp/workspace-1-existing.txt; else echo "$f" >> /tmp/workspace-1-new.txt; fi; done < /tmp/workspace-1-files.txt
printf '%s\n' apps/web/package.json pnpm-lock.yaml pnpm-workspace.yaml packages/db/prisma/schema.prisma >> /tmp/workspace-1-existing.txt
BK=/opt/jokas/backups/before-workspace-1-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/workspace-1-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/workspace-1-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"

undo() {
  tar xzf "$BK"
  while IFS= read -r f; do rm -f -- "$f"; done < /tmp/workspace-1-new.txt
  echo "$1 - everything put back as it was"
  exit 1
}

git apply --whitespace=nowarn /tmp/workspace-1.patch || undo "APPLY FAILED"
if grep -q "^ *protobufjs:" pnpm-workspace.yaml; then
  sed -i 's/^\( *protobufjs\):.*/\1: false/' pnpm-workspace.yaml
else
  sed -i 's/^allowBuilds:.*/&\n  protobufjs: false/' pnpm-workspace.yaml
fi
if ! grep -q "^model ReportWorkspace " packages/db/prisma/schema.prisma; then
  cat >> packages/db/prisma/schema.prisma <<'MODEL'

/// A person's own working copy of a report. The figures in it are a copy: nothing here changes the records.
model ReportWorkspace {
  id        String    @id @default(uuid())
  companyId String
  userId    String
  module    String    @db.VarChar(40)
  name      String    @db.VarChar(160)
  /// The workbook, gzipped and base64 encoded.
  data      String    @db.LongText
  createdAt DateTime  @default(now())
  updatedAt DateTime  @updatedAt
  deletedAt DateTime?

  @@index([companyId, userId, deletedAt])
}
MODEL
fi
echo "adding the spreadsheet packages (a few minutes)..."
pnpm --filter @jokas/web add -E --lockfile-only @univerjs/presets@1.6.3 @univerjs/preset-sheets-core@1.6.3 @univerjs/preset-sheets-filter@1.6.3 @univerjs/preset-sheets-sort@1.6.3 rxjs@7.8.2 || undo "PACKAGES FAILED"
grep -q '"@univerjs/presets": "1.6.3"' apps/web/package.json || undo "PACKAGES MISSING"
echo "applied"
echo "done. Next: run the deploy."
