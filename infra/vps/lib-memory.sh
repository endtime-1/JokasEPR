#!/usr/bin/env bash
# Memory rules for deploy.sh, so building the website cannot starve the server.
#
# On 2026-12-14 the website build used up the server's memory: the shell, the site and the API all stopped answering until
# the box was restarted. Two things made it likely: Node was allowed a 4 GB heap in every build worker (more than a small
# server has), and Next used two build workers at once. The rules below size both from the memory the server really has,
# refuse to start a build that cannot fit, and run the build at low priority so SSH and the running site keep answering.
#
# Sourced by deploy.sh. Needs the deploy script's log() function. Set MEMINFO_FILE only in tests.

deploy_memory_plan() {
  local meminfo="${MEMINFO_FILE:-/proc/meminfo}"
  local total avail swap_total swap_free
  total=$(awk '/^MemTotal:/ { print int($2 / 1024) }' "$meminfo" 2>/dev/null)
  avail=$(awk '/^MemAvailable:/ { print int($2 / 1024) }' "$meminfo" 2>/dev/null)
  swap_total=$(awk '/^SwapTotal:/ { print int($2 / 1024) }' "$meminfo" 2>/dev/null)
  swap_free=$(awk '/^SwapFree:/ { print int($2 / 1024) }' "$meminfo" 2>/dev/null)
  total=${total:-0}; avail=${avail:-0}; swap_total=${swap_total:-0}; swap_free=${swap_free:-0}

  # Node heap: 60% of the memory, never below 1 GB or above 4 GB.
  local heap=$(( total * 60 / 100 ))
  [ "$heap" -lt 1024 ] && heap=1024
  [ "$heap" -gt 4096 ] && heap=4096
  export NODE_OPTIONS="--max-old-space-size=${heap}"

  # Two Next build workers only when memory plus swap can carry two heaps; otherwise one.
  local workers=1
  [ $(( total + swap_total )) -ge 7000 ] && workers=2
  export NEXT_BUILD_CPUS="$workers"

  # Low priority, so the shell and the running site stay responsive while it builds.
  BUILD_PREFIX="nice -n 10"
  command -v ionice >/dev/null 2>&1 && BUILD_PREFIX="ionice -c2 -n7 nice -n 10"

  log "Memory: ${total} MB RAM (${avail} MB free), ${swap_total} MB swap (${swap_free} MB free). Node heap ${heap} MB, ${workers} build worker(s)."

  # A build that cannot fit takes the whole server down with it. Refuse it, and say how to fix that.
  local headroom=$(( avail + swap_free ))
  if [ "$headroom" -lt 2500 ] && [ "${FORCE_LOW_MEM:-0}" != "1" ]; then
    echo -e "\033[1;31mERROR: only ${headroom} MB of memory (free RAM plus free swap) is available, and a website build needs about 2500 MB.\033[0m"
    if [ "$swap_total" -lt 1024 ]; then
      echo "  This server has no swap space. Run once:  bash /opt/jokas/app/infra/vps/add-swap.sh   then deploy again."
    else
      echo "  Stop other heavy programs, or wait a few minutes for memory to free up, then deploy again."
    fi
    echo "  To build anyway (not recommended): FORCE_LOW_MEM=1 bash infra/vps/deploy.sh"
    return 1
  fi
  return 0
}
