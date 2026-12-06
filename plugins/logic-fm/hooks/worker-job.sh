#!/bin/bash
# Shared by run-worker, Watch and logic-fm-stop. Each process record contains
# its Bash PID (also the PGID for the worker) and its start time to detect reuse.
set -e

process_start() {
  local pid=$1 stat fields
  [[ $pid =~ ^[1-9][0-9]*$ ]] || return 1
  if [[ -r /proc/$pid/stat ]]; then
    IFS= read -r stat 2> /dev/null < "/proc/$pid/stat" || [ -n "$stat" ] || return 1
    read -ra fields <<< "${stat##*) }"
    [[ ${fields[0]} != Z && ${fields[0]} != X && -n ${fields[19]} ]] || return 1
    if [[ -r /proc/$pid/winpid ]]; then
      # MSYS exec preserves the POSIX PID but replaces the Windows process.
      # Field 22 follows the Windows creation time; the process directory's
      # mtime is the MSYS process start and survives exec.
      stat -c %Y "/proc/$pid"
    else
      echo "${fields[19]}"
    fi
  else
    # macOS has no /proc. lstart stays the same across exec.
    LC_ALL=C ps -p "$pid" -o stat= -o lstart= 2> /dev/null | awk '
      NF && $1 !~ /^[ZX]/ { $1=""; sub(/^ /,""); print; found=1 }
      END { if (!found) exit 1 }'
  fi
}

record_process() {
  local path=$1 pid=$2 start
  start=$(process_start "$pid") || return 1
  printf '%s %s\n' "$pid" "$start" > "$path.$$"
  mv -f -- "$path.$$" "$path"
}

same_process() {
  local start
  start=$(process_start "$1") && [ "$start" = "$2" ]
}

# The caller owns this process group. The runner is deliberately outside it
# so it can publish exit even if the group needs SIGKILL.
stop_group() {
  local group=$1 winpid i
  [[ $group =~ ^[1-9][0-9]*$ ]] && [ "$group" != 1 ] || return 0
  kill -0 -- "-$group" 2> /dev/null || return 0
  if [[ -r /proc/$group/winpid ]]; then
    # MSYS group signals cannot reach native grandchildren. Address the
    # Windows tree while its root still exists. Give GUI processes a chance
    # to close, then force any remaining console processes to exit.
    read -r winpid < "/proc/$group/winpid" || true
    if [[ $winpid =~ ^[1-9][0-9]*$ ]]; then
      MSYS2_ARG_CONV_EXCL='*' taskkill.exe /PID "$winpid" /T > /dev/null 2>&1 || true
      sleep 0.2
      if kill -0 "$group" 2> /dev/null; then
        MSYS2_ARG_CONV_EXCL='*' taskkill.exe /PID "$winpid" /T /F > /dev/null 2>&1 || true
      fi
    fi
  fi
  kill -TERM -- "-$group" 2> /dev/null || return 0
  for ((i = 0; i < 10; i++)); do
    kill -0 -- "-$group" 2> /dev/null || return 0
    sleep 0.1
  done
  kill -KILL -- "-$group" 2> /dev/null || true
}

# Each caller writes a complete status. Keep the first terminal result when
# two stop commands race each other or the runner's natural completion.
write_exit() {
  local dir=$1 code=$2
  printf '%s\n' "$code" > "$dir/exit.$$"
  mv -n -- "$dir/exit.$$" "$dir/exit"
  rm -f -- "$dir/exit.$$"
}

# macOS does not ship GNU timeout. Bound git and the Watch parser there as well.
run_limited() {
  local remaining=$1 parser timer rc=0
  shift
  if command -v timeout > /dev/null 2>&1; then
    timeout -k 1 "$remaining" "$@"
    return
  fi
  "$@" <&0 &
  parser=$!
  (
    sleep "$remaining" &
    nap=$!
    trap 'kill "$nap" 2>/dev/null || true' EXIT
    trap 'exit' TERM
    wait "$nap" && kill -KILL "$parser"
  ) < /dev/null > /dev/null 2>&1 &
  timer=$!
  wait "$parser" 2> /dev/null || rc=$?
  kill "$timer" 2> /dev/null || true
  wait "$timer" 2> /dev/null || true
  return "$rc"
}

checkout_state() {
  local cwd=$1 deadline=$2 head paths remaining
  if [ -z "$cwd" ]; then
    printf 'HEAD: unavailable\nChanged paths: unavailable\n'
    return
  fi
  remaining=$((deadline - SECONDS))
  ((remaining > 0)) || remaining=1
  ((remaining <= 4)) || remaining=4
  head=$(cd -- "$cwd" 2> /dev/null && run_limited "$remaining" git rev-parse --verify HEAD 2> /dev/null) || head=unavailable
  remaining=$((deadline - SECONDS))
  ((remaining > 0)) || remaining=1
  ((remaining <= 4)) || remaining=4
  paths=$(
    set -o pipefail
    cd -- "$cwd" 2> /dev/null || exit 1
    GIT_OPTIONAL_LOCKS=0 run_limited "$remaining" git status --porcelain --untracked-files=all 2> /dev/null \
      | awk 'NF {n++} END {print n+0}'
  ) || paths=unavailable
  printf 'HEAD: %s\nChanged paths: %s\n' "$head" "$paths"
}
