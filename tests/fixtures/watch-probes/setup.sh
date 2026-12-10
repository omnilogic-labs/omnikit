#!/bin/bash
# Sourced by the test shell immediately before the real Watch entry point.
set -e
if [ -n "$WATCH_TEST_PATH" ]; then
  # Git Bash adds /usr/bin at startup. Install the restricted fixture PATH now.
  PATH="$(cd "$WATCH_TEST_PATH" && pwd)"
fi

if [ -n "$WATCH_TEST_POLLS" ]; then
  # Unsetting Bash's special SECONDS variable makes it an ordinary integer.
  unset SECONDS
  SECONDS=0
  sleep() {
    if [ "$BASH_SUBSHELL" -gt 0 ]; then
      command sleep "$@"
      return
    fi
    SECONDS=$((SECONDS + $1))
    echo poll >> "$dir/polls"
    if [ -f "$dir/next-event" ]; then
      cat "$dir/next-event" >> "$stream"
      mv "$dir/next-event" "$dir/event-delivered"
    fi
  }
fi

if [ -n "$WATCH_TEST_EPOCH" ]; then
  date() {
    if [ "$1" = +%s ]; then echo "$WATCH_TEST_EPOCH"; else command date "$@"; fi
  }
fi

if [ -n "$WATCH_TEST_SCAN" ]; then
  WATCH_AWK=$(type -P awk)
  WATCH_JOB=$(cd "$1" && pwd)
  export WATCH_AWK WATCH_JOB
  PATH="$(cd "$WATCH_PROBES" && pwd):$PATH"
  # A completed page can advance the test scheduler while the scan is busy.
  export WATCH_PID=$$
  trap 'SECONDS=$deadline' USR1
fi
