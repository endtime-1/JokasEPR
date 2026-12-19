#!/usr/bin/env bash
# Creates the key that protects staff national ID, bank account, SSNIT and TIN numbers, and adds it to the server's .env.
#
#   sudo -iu deploy bash /opt/jokas/app/infra/vps/set-field-key.sh
#
# Safe by design:
#   - It never replaces a key that is already there (that would make protected values unreadable).
#   - It copies .env to .env.bak-<time> first.
#   - It shows the key ONCE. Save it in your password manager at once, and keep a second copy somewhere else (printed, or another
#     person's safe): without this key the protected values cannot be recovered from ANY backup.
# It does not restart anything. See docs/staff-data-protection.md for the next steps.
set -u

ENV_FILE="${ENV_FILE:-/opt/jokas/app/.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "ERROR: $ENV_FILE was not found. Nothing was changed."
  exit 1
fi

if grep -Eq '^FIELD_ENCRYPTION_KEY=.+' "$ENV_FILE" && ! grep -Eq '^FIELD_ENCRYPTION_KEY=("")?$' "$ENV_FILE"; then
  echo "A key is already set in $ENV_FILE. Nothing was changed (replacing it would make protected values unreadable)."
  exit 0
fi

# make the key: 48 random bytes, as one line of text
if command -v openssl >/dev/null 2>&1; then
  KEY="$(openssl rand -base64 48 | tr -d '\n')"
else
  KEY="$(head -c 48 /dev/urandom | base64 | tr -d '\n')"
fi
if [ "${#KEY}" -lt 32 ]; then
  echo "ERROR: could not make a good key. Nothing was changed."
  exit 1
fi

BACKUP="$ENV_FILE.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$ENV_FILE" "$BACKUP" || { echo "ERROR: could not back up $ENV_FILE. Nothing was changed."; exit 1; }
chmod 600 "$BACKUP" 2>/dev/null || true

# drop an empty placeholder line if there is one, make sure the file ends with a newline, then add the key
sed -i '/^FIELD_ENCRYPTION_KEY=\(""\)\?$/d' "$ENV_FILE"
[ -n "$(tail -c1 "$ENV_FILE")" ] && printf '\n' >> "$ENV_FILE"
printf 'FIELD_ENCRYPTION_KEY="%s"\n' "$KEY" >> "$ENV_FILE"

# check what was written
if ! grep -Fq "FIELD_ENCRYPTION_KEY=\"$KEY\"" "$ENV_FILE"; then
  echo "ERROR: the key was not written correctly. Restoring the backup."
  cp -p "$BACKUP" "$ENV_FILE"
  exit 1
fi

echo
echo "=================================================================================="
echo " YOUR NEW KEY (shown once). Save it NOW in your password manager:"
echo
echo "   $KEY"
echo
echo " Keep a SECOND copy somewhere else. Without this key, protected staff numbers"
echo " cannot be recovered from any backup. Do not send it by email or chat."
echo "=================================================================================="
echo
echo "Added to $ENV_FILE (the old file is saved as $BACKUP)."
echo "Next: restart the API so it uses the key, then do the preview. See docs/staff-data-protection.md."
