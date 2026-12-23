# Off-site, encrypted backups

Why: the nightly backup (`infra/vps/backup.sh`, cron 02:15 as user `deploy`) keeps 14 copies on the same server. If the server is lost, so are the copies. This adds a second, encrypted copy in storage the server cannot lose.

What is sent each night: the database dump (`db-*.sql.gz`) and the uploads archive (`uploads-*.tar.gz`). Both contain staff and customer data, so they are encrypted on the server before they leave it. The provider only ever sees unreadable files.

## One-time setup (owner, about 30 minutes)

1. **Create the storage.** Recommended: Backblaze B2 (first 10 GB free, then a few dollars per TB per month). Cloudflare R2 or any S3-compatible storage works the same way.
   - Create a **private** bucket, for example `jokas-offsite-backups`.
   - Create an **application key restricted to that bucket** (read and write). Note the key id and the key. Never use the account master key.
2. **Install rclone** (as root on the server): `apt-get install -y rclone`
3. **Configure rclone as the `deploy` user**, because the cron job runs as `deploy`:
   - `sudo -iu deploy rclone config`
   - New remote `offsite`: type `b2` (or `s3` for R2), paste the key id and key.
   - New remote `offsite-crypt`: type `crypt`, remote `offsite:jokas-offsite-backups`, filename encryption `standard`, set **two long passwords** (the password and the salt).
4. **Write the two crypt passwords on paper and keep them in a safe place that is NOT the server.** Without them the backups cannot be read, by anyone, ever. Also keep a copy of the rclone config text outside the server (`sudo -iu deploy rclone config show`; store it with the passwords).
5. **Test once by hand:** `sudo -iu deploy bash -lc 'bash /opt/jokas/app/infra/vps/backup.sh'`. The last lines should say `off-site copy ok`.
6. From the next night on, cron does it automatically. Files older than 30 days are removed from the off-site copy.

The script never fails the local backup because of the off-site step being absent; if the remote is configured but the upload fails, the job reports `OFF-SITE COPY FAILED` in `/opt/jokas/backups/backup.log` and exits with an error.

## Restore drill (do this once now, then every quarter)

A backup you have never restored is a hope, not a backup.

1. On a **separate** machine or a throwaway database (never on the live database): install rclone, add the same two remotes with the saved passwords.
2. List what is there: `rclone ls offsite-crypt:daily/`
3. Download the newest dump: `rclone copy offsite-crypt:daily/db-<stamp>.sql.gz .`
4. Restore into an empty scratch MariaDB: `gunzip -c db-<stamp>.sql.gz | mariadb scratchdb`
5. Check: row counts of a few big tables (customers, invoices, stock movements) and the latest invoice date match what you expect.
6. Write the date and result in your ops log.

## If the server is lost

1. Create a new server with `infra/vps/setup.sh`.
2. Install rclone and recreate the two remotes from the saved config and passwords.
3. Restore the newest database dump and the uploads archive (see the restore drill).
4. Deploy the current branch with `infra/vps/deploy.sh`.
5. Point the domain at the new server.
