# Monitoring and alerts

`infra/vps/monitor.sh` checks the system every 5 minutes and emails you when something is wrong. It only looks; it never changes the application, the database or the uploads.

## What it checks

| Check | Problem when |
|---|---|
| api | the API health address does not answer 200 |
| web | the web site does not answer |
| shop | the online shop does not answer |
| processes | any of jokas-api, jokas-web, jokas-storefront is not online in pm2 |
| disk | the disk is 85% full or more (`MONITOR_DISK_PERCENT`) |
| memory | memory use is 92% or more (`MONITOR_MEM_PERCENT`) |
| backup | the newest nightly database backup is older than 26 hours or missing |
| certificate | (only if `MONITOR_HOST` is set) the TLS certificate expires in under 14 days |

A problem must be seen twice in a row (about 10 minutes) before the first email, so a brief restart does not wake anyone. While it lasts you get a reminder about hourly, and a "RECOVERED" email when it clears.

Current state at any time: `cat /opt/jokas/monitor/status.txt`. History: `/opt/jokas/monitor/monitor.log`.

## One-time setup (as root, once)

1. Make the folder: `mkdir -p /opt/jokas/monitor && chown deploy:deploy /opt/jokas/monitor`
2. Add to the server's `.env` (`/opt/jokas/app/.env`) these lines. `ALERT_EMAIL` is who is told; separate several with commas:
   `ALERT_EMAIL="you@example.com"` and, optionally, `MONITOR_HOST="your-domain.com"`
3. Install the schedule for the `deploy` user (`sudo -iu deploy crontab -e`), adding:
   `*/5 * * * * bash /opt/jokas/app/infra/vps/monitor.sh >> /opt/jokas/monitor/monitor.log 2>&1`
4. Check it: `sudo -iu deploy bash /opt/jokas/app/infra/vps/monitor.sh; cat /opt/jokas/monitor/status.txt`. Every line should say `ok`.
5. Prove the email works: set `MONITOR_DISK_PERCENT="1"` in `.env`, wait 10 minutes for a "disk" email, then remove that line (a "RECOVERED" email follows).

## What it cannot do

If the whole server is off or the network is cut, the server cannot email you. Add a free **external** check as well, for example UptimeRobot or Better Stack, pointed at your site address, with email or WhatsApp alerts to you. It takes five minutes.

## Log rotation

`monitor.log` grows slowly (a line per problem). Add this file as root so the logs never fill the disk:

```
/opt/jokas/monitor/monitor.log /opt/jokas/backups/backup.log {
    weekly
    rotate 8
    compress
    missingok
    notifempty
    copytruncate
}
```

Save it as `/etc/logrotate.d/jokas`.
