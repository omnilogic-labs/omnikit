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

# The checkout's state for a stop or terminal report, read from inside it.
# Work that is committed, or committed and pushed, counts as much as edits:
# a report of "0 uncommitted paths" alone reads as "no work" when it is not.
git_state() {
  local sha subject branch def base= b ahead upstream behind remote
  if ! sha=$(git rev-parse -q --verify HEAD); then
    echo "HEAD: none (no commits)"
  else
    subject=$(git log -1 --format=%s HEAD)
    branch=$(git symbolic-ref -q --short HEAD) || branch="(detached HEAD)"
    # The base is the default branch: origin's when it names one, else main or
    # master, preferring the local branch the work started from.
    def=$(git symbolic-ref -q --short refs/remotes/origin/HEAD) && def=${def#origin/}
    for b in "$def" main master; do
      [ -n "$b" ] || continue
      if git rev-parse -q --verify "refs/heads/$b" > /dev/null; then
        base=$b
        break
      fi
      if git rev-parse -q --verify "refs/remotes/origin/$b" > /dev/null; then
        base=origin/$b
        break
      fi
    done
    if [ -n "$base" ] && ahead=$(git rev-list --count "$base..HEAD"); then
      [ "$ahead" = 1 ] && b=commit || b=commits
      echo "Branch: $branch, $ahead $b ahead of $base"
    else
      echo "Branch: $branch (no main or master to compare with)"
    fi
    echo "HEAD: $sha $subject"
    if upstream=$(git rev-parse -q --abbrev-ref --symbolic-full-name '@{upstream}' 2> /dev/null); then
      behind=$(git rev-list --count "$upstream..HEAD")
      if [ "$behind" = 0 ]; then
        echo "Pushed: yes, HEAD is on $upstream"
      else
        [ "$behind" = 1 ] && b=commit || b=commits
        echo "Pushed: no, $behind $b not on $upstream"
      fi
    elif remote=$(git branch -r --contains HEAD --format='%(refname:short)' 2> /dev/null | head -n 1) && [ -n "$remote" ]; then
      echo "Pushed: yes, HEAD is on $remote"
    else
      echo "Pushed: no, HEAD is on no remote branch"
    fi
  fi
  printf 'Uncommitted paths: %s\n' "$(git status --porcelain --untracked-files=all | awk 'NF {n++} END {print n+0}')"
}

# Prints git_state for cwd, bounded by the caller's deadline (at least two
# seconds, at most eight). Lines printed before a timeout are kept.
checkout_state() {
  local cwd=$1 deadline=$2 remaining state rc=0
  if [ -z "$cwd" ]; then
    echo "Checkout: unavailable (no cwd)"
    return
  fi
  if ! (cd -- "$cwd" 2> /dev/null && git rev-parse --git-dir > /dev/null 2>&1); then
    echo "Checkout: unavailable (not a git checkout: $cwd)"
    return
  fi
  remaining=$((deadline - SECONDS))
  ((remaining >= 2)) || remaining=2
  ((remaining <= 8)) || remaining=8
  state=$(
    cd -- "$cwd" || exit 1
    GIT_OPTIONAL_LOCKS=0 run_limited "$remaining" bash -c "$(declare -f git_state); git_state" 2> /dev/null
  ) || rc=$?
  [ -z "$state" ] || printf '%s\n' "$state"
  if [ "$rc" -ne 0 ]; then echo "Checkout: incomplete (git exit $rc)"; fi
}
