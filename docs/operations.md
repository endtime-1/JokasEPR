# Jokas ERP - running it day to day (VPS)

This replaces the backup and hosting notes in `backup-and-recovery.md` and `architecture.md`, which describe the old shared host and PostgreSQL. Production is a single Ubuntu VPS with MariaDB, pm2 and nginx.

## What protects the data

| What | How often | Where | Kept |
|---|---|---|---|
| Database dump + uploaded files | nightly, 02:15 | `/opt/jokas/backups` | 14 days |
| Before every deploy | each deploy | `/opt/jokas/backups` | 14 days |
| Whole-server snapshot | by hand, before big changes | Hostinger panel | latest one |
| Copy outside the server | planned (Google Drive) | not yet | - |

The nightly job is the `deploy` user's crontab: `15 2 * * * bash /opt/jokas/app/infra/vps/backup.sh >> /opt/jokas/backups/backup.log 2>&1`.
Check it ran: `ls -lt /opt/jokas/backups | head -n 4` shows files dated today.

## Proving a backup restores (do this monthly)

As the deploy user, put the script on the server, then run it as root:

    sudo -iu deploy bash -lc 'cd /opt/jokas/app && git fetch origin foundation-1 && git show FETCH_HEAD:infra/vps/verify-restore.sh > /tmp/verify-restore.sh'
    bash /tmp/verify-restore.sh

It restores the newest backup into a spare database, compares row counts with the live one and removes the spare. It never changes the live database. The last line says `RESTORE TEST PASSED` or `RESTORE TEST FAILED`.

## Knowing when something is down

`infra/vps/heartbeat.sh` runs every 5 minutes. It checks the API (and so the database), the website, the shop and the disk, then reports to Healthchecks.io, which emails you if a report says something is wrong or if reports stop (the whole server being off).

Set up once:
1. Make a free account at healthchecks.io and create a check called "Jokas server". Set the period to 5 minutes and the grace time to 10 minutes. Add your email under Integrations.
2. Copy the check's "ping URL".
3. On the server: `sudo -iu deploy bash -lc 'mkdir -p /opt/jokas/bin /opt/jokas/shared'`, then put the script in place and the URL in its secret file, then schedule it (see the step-by-step message that came with this change).

## Restoring in an emergency

1. Decide which backup (usually the newest `db-*.sql.gz`).
2. `pm2 stop jokas-api jokas-web jokas-storefront`
3. `gunzip -c /opt/jokas/backups/db-YYYYMMDD-HHMMSS.sql.gz | mariadb jokas_erp` (this REPLACES the live data, so only do it when the live database is already lost or ruined).
4. `pm2 start all`, then `curl -s http://127.0.0.1:4001/health` must print `ok`.
5. Uploaded files: `tar -xzf /opt/jokas/backups/uploads-YYYYMMDD-HHMMSS.tar.gz -C /opt/jokas/shared`.

## Known gaps (as of December 2026)

- Backups are only on the server until the Google Drive copy is set up.
- The migration history cannot build a database from nothing (its first migration is PostgreSQL). A new database can only come from a backup, or from `prisma db push` plus `scripts/fin-test-db.js` for tests. Fix planned: a single baseline migration.
- Production is deployed by hand with patches applied on the server. Fix planned: one trunk branch, deploy from a tag.
