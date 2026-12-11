# shellcheck shell=bash
# with_timeout <seconds> <command>...: run the command, killing it after
# <seconds>; 124 when it was killed, as coreutils `timeout` returns. Pure
# bash, because macOS has no `timeout`. The watchdog's stdio goes to
# /dev/null so no stray `sleep` holds the caller's pipes open.
#
# Sourced by offsite-raw-csv.sh and offsite-manifest.sh (#3478, #3080).
with_timeout() {
  local secs="$1" pid dog rc=0 flag
  shift
  flag="$(mktemp)"
  rm -f "${flag}"
  "$@" &
  pid=$!
  (
    sleep "${secs}" &
    s=$!
    trap 'kill "${s}" 2>/dev/null; exit 0' TERM
    wait "${s}"
    : >"${flag}"
    pkill -TERM -P "${pid}" 2>/dev/null || true
    kill -TERM "${pid}" 2>/dev/null || true
  ) </dev/null >/dev/null 2>&1 &
  dog=$!
  wait "${pid}" || rc=$?
  kill -TERM "${dog}" 2>/dev/null || true
  wait "${dog}" 2>/dev/null || true
  # (A command that finished just as the watchdog fired keeps its status.)
  if [ -e "${flag}" ] && [ "${rc}" != 0 ]; then
    rm -f "${flag}"
    return 124
  fi
  rm -f "${flag}"
  return "${rc}"
}
