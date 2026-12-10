#!/usr/bin/env bash
# Fix: web logins pass the visitor address to the API.
set -u
cd /opt/jokas/app || exit 1
git fetch -q origin login-address || { echo "fetch failed"; exit 1; }
git diff af7f61c 249c465 -- apps packages > /tmp/login-address.patch
git apply --numstat /tmp/login-address.patch | cut -f3 > /tmp/login-address-files.txt
echo "files in patch: $(wc -l < /tmp/login-address-files.txt)"
if ! git apply --check --whitespace=nowarn /tmp/login-address.patch; then echo "PATCH DOES NOT FIT - nothing changed"; exit 1; fi
echo "patch fits"
: > /tmp/login-address-existing.txt
while IFS= read -r f; do [ -f "$f" ] && echo "$f" >> /tmp/login-address-existing.txt; done < /tmp/login-address-files.txt
BK=/opt/jokas/backups/before-login-address-$(date +%F-%H%M).tgz
tar czf "$BK" -T /tmp/login-address-existing.txt || { echo "BACKUP FAILED - nothing changed"; exit 1; }
NB=$(tar tzf "$BK" | wc -l); NE=$(wc -l < /tmp/login-address-existing.txt)
[ "$NB" -gt 0 ] && [ "$NB" -eq "$NE" ] || { echo "BACKUP CHECK FAILED ($NB of $NE) - nothing changed"; exit 1; }
echo "backup ok: $BK ($NB files)"
git apply --whitespace=nowarn /tmp/login-address.patch && echo "applied" || { echo "APPLY FAILED"; exit 1; }
echo "done. Next: run the deploy."
