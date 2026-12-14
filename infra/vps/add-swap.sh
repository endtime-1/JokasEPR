#!/usr/bin/env bash
# Adds swap space (extra memory on disk) to this server, once. Safe to run again: it does nothing if enough swap exists.
# Swap is what lets a heavy build slow down instead of freezing the whole server when memory runs out.
#
#   bash /opt/jokas/app/infra/vps/add-swap.sh          # adds 4 GB
#   SWAP_GB=2 bash /opt/jokas/app/infra/vps/add-swap.sh
#
# Run as root. It never touches your data: it creates one file, /swapfile, and turns it on.
set -u

SWAP_GB="${SWAP_GB:-4}"
SWAP_FILE="${SWAP_FILE:-/swapfile}"
FSTAB="${FSTAB_FILE:-/etc/fstab}"
SYSCTL_FILE="${SYSCTL_FILE:-/etc/sysctl.d/99-jokas-swap.conf}"

[ "$(id -u)" = "0" ] || { echo "ERROR: run this as root."; exit 1; }
case "$SWAP_GB" in ''|*[!0-9]*) echo "ERROR: SWAP_GB must be a whole number of gigabytes."; exit 1 ;; esac

have_mb=$(awk '/^SwapTotal:/ { print int($2 / 1024) }' /proc/meminfo)
if [ "${have_mb:-0}" -ge $(( SWAP_GB * 1024 * 9 / 10 )) ]; then
  echo "Swap is already set up (${have_mb} MB). Nothing to do."
  free -m
  exit 0
fi

if [ -e "$SWAP_FILE" ]; then
  echo "ERROR: $SWAP_FILE already exists but is not in use. Not touching it. Look at it first:  ls -la $SWAP_FILE ; swapon --show"
  exit 1
fi

# Needs the swap size plus 2 GB left over on the disk.
dir="$(dirname "$SWAP_FILE")"
free_mb=$(df -Pm "$dir" | awk 'NR==2 { print $4 }')
need_mb=$(( SWAP_GB * 1024 + 2048 ))
if [ "${free_mb:-0}" -lt "$need_mb" ]; then
  echo "ERROR: not enough disk space: ${free_mb} MB free, ${need_mb} MB needed (swap plus 2 GB spare). Try SWAP_GB=2."
  exit 1
fi

echo "Creating ${SWAP_GB} GB of swap at $SWAP_FILE ..."
if ! fallocate -l "${SWAP_GB}G" "$SWAP_FILE" 2>/dev/null; then
  dd if=/dev/zero of="$SWAP_FILE" bs=1M count=$(( SWAP_GB * 1024 )) status=none || { rm -f "$SWAP_FILE"; echo "ERROR: could not create the file."; exit 1; }
fi
chmod 600 "$SWAP_FILE"
mkswap "$SWAP_FILE" >/dev/null || { rm -f "$SWAP_FILE"; echo "ERROR: mkswap failed."; exit 1; }
swapon "$SWAP_FILE" || { rm -f "$SWAP_FILE"; echo "ERROR: could not turn the swap on."; exit 1; }

# Keep it after a restart.
grep -qs "^$SWAP_FILE " "$FSTAB" || echo "$SWAP_FILE none swap sw 0 0" >> "$FSTAB"
# Use swap only when memory is nearly gone, so normal work stays fast.
mkdir -p "$(dirname "$SYSCTL_FILE")"
echo "vm.swappiness=10" > "$SYSCTL_FILE"
sysctl -q -p "$SYSCTL_FILE" >/dev/null 2>&1 || sysctl -q vm.swappiness=10 >/dev/null 2>&1 || true

echo "Done. Swap is on and will stay on after a restart."
free -m
