#!/bin/bash
# Watches one external worker job for the external-runner agent, so what the
# worker says shows in that agent's transcript soon after it says it.
#
# Usage: watch-worker.sh <job dir> [max seconds]
#
# Each call returns on the first of:
#   DONE exit <code>   the job's exit file appeared; the final message follows
#   STALE ...          no exit file well past the job's timeout
#   UPDATE ...         the worker wrote a new message; the call waits WATCH_BATCH
#                      seconds (default 30) after the first one, so one return
#                      carries everything said in that window
#   RUNNING ...        max seconds (default WATCH_MAX, else 540) passed with no
#                      new message: a silent worker costs one return per 9 minutes
# Before that line it prints what the worker wrote since the previous call,
# raw: its messages as written (trimmed), then the command it is running or ran
# last, and how many commands and edits went by. Commands and edits alone never
# end a call. The read position is kept in <job dir>/watch.seen, in bytes.
# It exits 0 in every case but a bad job dir; the job's own code is on the
# DONE line.
set -e
# Byte offsets: ${#var} counts bytes, not characters.
export LC_ALL=C

dir=$1
max=${2:-${WATCH_MAX:-540}}
batch=${WATCH_BATCH:-30}
if [ -z "$dir" ] || [ ! -f "$dir/params" ]; then
  echo "watch-worker: usage: watch-worker.sh <job dir> [max seconds]" >&2
  exit 2
fi

{
  IFS= read -r engine || true
  IFS= read -r _cwd || true
  IFS= read -r timeout_sec || true
} < "$dir/params"
timeout_sec=${timeout_sec:-1800}
started=$(stat -c %Y "$dir/params" 2> /dev/null || stat -f %m "$dir/params")
stream="$dir/stream.jsonl"
has_jq=0
command -v jq > /dev/null 2>&1 && has_jq=1

# The longest message printed whole; longer ones are cut with a marker.
MSG_MAX=4000

mmss() { printf '%02d:%02d' $(($1 / 60)) $(($1 % 60)); }

size_of() { { wc -c < "$stream" 2> /dev/null || echo 0; } | tr -d ' '; }

# The complete lines between two byte offsets of the stream.
lines_between() {
  [ "$2" -gt "$1" ] || return 0
  tail -c +$(($1 + 1)) "$stream" 2> /dev/null | head -c $(($2 - $1))
}

seen=$(cat "$dir/watch.seen" 2> /dev/null || echo 0)
[[ $seen =~ ^[0-9]+$ ]] || seen=0
[ "$seen" -le "$(size_of)" ] || seen=0
scanned=$seen

# Moves scanned past the complete lines added since, and says (exit 0) whether
# any of them is a message from the worker.
scan() {
  local size chunk complete
  size=$(size_of)
  [ "$size" -gt "$scanned" ] || return 1
  chunk=$(
    lines_between "$scanned" "$size"
    echo x
  )
  chunk=${chunk%x}
  [[ $chunk == *$'\n'* ]] || return 1
  complete="${chunk%$'\n'*}"$'\n'
  scanned=$((scanned + ${#complete}))
  case "$engine" in
    codex) printf '%s' "$complete" | grep '"type":"item.completed"' | grep -q '"type":"agent_message"' ;;
    agy) printf '%s' "$complete" | grep '"step_type":"agent_response"' | grep -q '"text_delta":"[^"]' ;;
    *) printf '%s' "$complete" | grep -q '"text"' ;;
  esac
}

# Prints a message trimmed, indented, cut at MSG_MAX bytes.
print_message() {
  local m=$1
  m="${m#"${m%%[![:space:]]*}"}"
  m="${m%"${m##*[![:space:]]}"}"
  [ -n "$m" ] || return 0
  [ "${#m}" -le "$MSG_MAX" ] || m="${m:0:$MSG_MAX} [cut]"
  printf '%s\n' "$m" | sed 's/^/  /'
}

# Prints what the stream lines between seen and scanned say, then saves scanned.
report() {
  local new elapsed count msgs facts
  elapsed=$(mmss $(($(date +%s) - started)))
  new=$(lines_between "$seen" "$scanned")
  count=0
  [ -z "$new" ] || count=$(printf '%s\n' "$new" | grep -c .)
  seen=$scanned
  echo "$seen" > "$dir/watch.seen"
  if [ "$count" -eq 0 ]; then
    echo "[$elapsed] $engine: no new output"
    return
  fi
  echo "[$elapsed] $engine: $count new events"
  if [ "$has_jq" -eq 0 ]; then
    printf '%s\n' "$new" | tail -n 3 | while IFS= read -r l; do printf '  %s\n' "${l:0:300}"; done
    return
  fi
  # Each message as one NUL-terminated record; then one facts line.
  case "$engine" in
    codex)
      msgs='.[] | select(.type == "item.completed" and .item.type == "agent_message") | .item.text // empty'
      facts='def cmd: (.item.command // "") | (capture("^\\S*bash -l?c '"'"'(?<c>.*)'"'"'$"; "s").c // .);
        ([.[] | select(.item.type == "command_execution")] | last) as $c
        | ([.[] | select(.type == "item.completed" and .item.type == "command_execution")] | length) as $n
        | ([.[] | select(.type == "item.completed" and .item.type == "file_change") | .item.changes // [] | length] | add // 0) as $e
        | (if $c == null then "" elif $c.type == "item.started" then "now running: \($c | cmd)"
           else "last command: \($c | cmd) (exit \($c.item.exit_code // "?"))" end) as $now
        | [($now | gsub("\\s+"; " ")), "\($n) commands, \($e) edits since the last report"] | map(select(. != "")) | join("\n")'
      ;;
    agy)
      msgs='[.[] | .step_update? // empty | select(.step_type == "agent_response")]
        | group_by(.step_index) | .[] | map(.text_delta // "") | join("")'
      facts='[.[] | .step_update? // empty | select(.step_type == "tool")] as $t
        | ([$t[] | select(.tool_name == "run_command")] | last) as $c
        | ([$t[] | select(.tool_name == "run_command" and .state == "DONE")] | length) as $n
        | ([$t[] | select(.state == "DONE" and (.tool_name | test("^(edit|write|replace|create)_?file")))] | length) as $e
        | (if $c == null then "" elif $c.state != "DONE" then "now running: \($c.tool_info.parameters.CommandLine // "")"
           else "last command: \($c.tool_info.parameters.CommandLine // "") (exit \(($c.tool_info.output // "") | capture("exited with code (?<x>-?[0-9]+)").x // "?"))" end) as $now
        | [($now | gsub("\\s+"; " ")), "\($n) commands, \($e) edits since the last report"] | map(select(. != "")) | join("\n")'
      ;;
    *)
      msgs='.[] | .text // empty'
      facts='""'
      ;;
  esac
  local said=0 m
  while IFS= read -r -d '' m; do
    [ "$said" -eq 1 ] || echo "worker said:"
    said=1
    print_message "$m"
  done < <(printf '%s\n' "$new" | jq -R 'fromjson? // empty' 2> /dev/null | jq -sj "[$msgs] | map(select(test(\"\\\\S\"))) | .[] | . + \"\\u0000\"" 2> /dev/null || true)
  printf '%s\n' "$new" | jq -R 'fromjson? // empty' 2> /dev/null | jq -sr "$facts" 2> /dev/null \
    | tr -d '\r' | while IFS= read -r l; do [ -z "$l" ] || printf '%s\n' "${l:0:300}"; done || true
}

begin=$SECONDS
due=
while true; do
  if [ -f "$dir/exit" ]; then
    scan || true
    report
    echo "DONE exit $(tr -d '[:space:]' < "$dir/exit")"
    echo "--- final message ---"
    cat "$dir/last.txt" 2> /dev/null || echo "(no last.txt)"
    exit 0
  fi
  if [ $(($(date +%s) - started)) -gt $((timeout_sec + 120)) ]; then
    scan || true
    report
    echo "STALE: no exit file $((timeout_sec + 120))s after the job started; stderr tail:"
    tail -n 20 "$dir/stderr.log" 2> /dev/null || true
    exit 0
  fi
  if scan && [ -z "$due" ]; then due=$((SECONDS + batch)); fi
  if [ -n "$due" ] && [ "$SECONDS" -ge "$due" ]; then
    report
    echo "UPDATE: pass on what the worker said, then run this command again"
    exit 0
  fi
  if [ $((SECONDS - begin)) -ge "$max" ]; then
    report
    if [ -n "$due" ]; then
      echo "UPDATE: pass on what the worker said, then run this command again"
    else
      echo "RUNNING: the worker said nothing new; run this command again"
    fi
    exit 0
  fi
  sleep 1
done
