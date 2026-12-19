# Protecting staff personal numbers

Staff **national ID, bank account, SSNIT and TIN numbers** are the most sensitive information in the system. This protects them in three ways:

1. **Encrypted in the database.** Someone who gets the database, or a backup, sees scrambled text, not numbers.
2. **Hidden on screen.** A staff record shows only the last four characters (`••••6789`). People who manage HR can press **Show ID and bank numbers in full**; the numbers are shown for one minute, and the lookup is recorded in the access log (visible to the owner under Finance → Settings → Controls review).
3. **Used in full only where needed.** The bank payment file and the Finance pay-run screens use the real account number. Payslips show the bank account as the last four characters only. Workbook reports show protected numbers hidden.

The bank account that Finance copies onto each pay-run line is protected the same way.

## What you must understand first

- **The key is everything.** Protected numbers can only be read with the key. If the key is lost, the numbers are lost, **from every backup**. Save it in your password manager the moment it is shown, and keep a second copy somewhere else (printed in a safe, or with a second trusted person). Never send it by email or chat.
- **Backups made before the conversion contain the numbers as plain text.** The daily backups age out after 14 days. Keep the one made just before the conversion (for the way back) in a safe place, and delete it once you are confident, about a month later.
- **This protects the database, not a person who is allowed to look.** People with HR-manage access can still see the numbers in full, and that is recorded.
- **Not covered by this step:** supplier and company bank details, customer details, uploaded files. Ask if you want those done next.

## Steps (on the server, as root, one at a time)

**Before you start:** the new version must already be deployed, nobody should be in the middle of a deploy (`pgrep -af "infra/vps/deploy.sh"` prints nothing), and you have a Hostinger snapshot from today if you can make one.

### 1. Take a backup, and check it

```
sudo -iu deploy bash /opt/jokas/app/infra/vps/backup.sh
```

```
ls -lt /opt/jokas/backups | head -5
```

The newest database file should have today's date and a sensible size (several MB). Copy that file's name somewhere: it is your way back.

### 2. Make the key

```
sudo -iu deploy bash /opt/jokas/app/infra/vps/set-field-key.sh
```

It prints the key **once**. Save it now. It refuses to replace a key that already exists, and it saves the old `.env` as `.env.bak-<time>`.

### 3. Restart the API so it uses the key

```
sudo -iu deploy pm2 restart jokas-api --update-env
```

```
curl -s http://127.0.0.1:4001/health
```

It should answer OK. From now on, **new and edited** staff numbers are stored protected. Existing ones are still plain until step 5.

### 4. Preview the conversion (changes nothing)

```
sudo -iu deploy bash -lc 'cd /opt/jokas/app && set -a && . ./.env && set +a && node apps/api/dist/modules/hr/protect-staff-data.js'
```

It prints how many staff records and pay-run lines would change, with a few examples shown hidden. Nothing is changed.

### 5. Convert

```
sudo -iu deploy bash -lc 'cd /opt/jokas/app && set -a && . ./.env && set +a && node apps/api/dist/modules/hr/protect-staff-data.js --apply --confirm-backup'
```

Every value is protected, read back and compared with the original **before** it is saved, and again at the end. The last line must say `VERIFIED: every value is protected and reads back.` It is safe to run again, and safe while people are using the system (a record someone edits during the run is skipped and picked up the next time).

### 6. Check in the app

- Open a staff record: the ID, bank, SSNIT and TIN show as `••••` plus four characters.
- As an HR manager, press **Show ID and bank numbers in full**: the real numbers appear, then hide again after a minute.
- Download a **bank payment file** for an approved month: the account numbers are the real ones.
- Open a Finance pay run: the bank column shows real account numbers.
- Edit a staff record and save it without touching the bank boxes: the number is kept. (The boxes start empty; empty means "keep".)

## The way back

If anything is wrong and you want the numbers readable again **without losing recent changes**, run the same command with `--reverse`:

```
sudo -iu deploy bash -lc 'cd /opt/jokas/app && set -a && . ./.env && set +a && node apps/api/dist/modules/hr/protect-staff-data.js --reverse --apply --confirm-backup'
```

It turns every protected value back into plain text, with the same checks. The last line must say `VERIFIED: no value is protected any more.` Run it **before** removing the key. Restoring the backup from step 1 is the last resort: it also brings back the old data, losing everything entered since.

## If a staff number looks wrong afterwards

- A screen showing `••••` where a number should be, or an error mentioning `FIELD_ENCRYPTION_KEY`, means the API cannot see the key: check the `.env` line exists and the API was restarted with `--update-env`.
- An error saying a value "was changed, damaged, or made with a different key" means the key in `.env` is not the key the values were protected with. **Do not run the conversion again.** Put the original key back (from your password manager), and restart.

## Not supported yet

- **Changing the key** (rotation). The format allows it later; today there is one key.
- **Searching staff by ID or bank number.** Nothing in the system did this, and it cannot be done on protected values.
