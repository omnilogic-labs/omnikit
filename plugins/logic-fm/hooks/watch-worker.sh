#!/bin/bash
# Watches one external worker job for the external-runner agent.
#
# Usage: watch-worker.sh <job dir> [max seconds]
#
# Each call returns when the job exits (DONE), goes past its grace period
# (STALE), or has new messages to report (UPDATE). The first new message
# starts a WATCH_BATCH window (30 seconds by default). The whole call is
# capped at 120 seconds. A lower max seconds argument or WATCH_MAX can
# shorten it. If only commands, edits or silence fill that window, the
# status is RUNNING.
#
# The report describes new events and the latest known worker activity.
# watch.seen holds the byte offset of the last complete line reported.
# The job's exit code is printed on the DONE line.
set -e
# Byte offsets: ${#var} counts bytes, not characters.
export LC_ALL=C

dir=$1
limit=120
max=${2:-${WATCH_MAX:-$limit}}
if ! [ "$max" -ge 0 ] 2> /dev/null || ! [ "$max" -le "$limit" ]; then max=$limit; fi
batch=${WATCH_BATCH:-30}
begin=$SECONDS
if [ -z "$dir" ] || [ ! -f "$dir/params" ]; then
  echo "watch-worker: usage: watch-worker.sh <job dir> [max seconds]" >&2
  exit 2
fi

{
  IFS= read -r engine || true
  IFS= read -r cwd || true
  IFS= read -r timeout_sec || true
} < "$dir/params"
timeout_sec=${timeout_sec:-1800}
mtime() { stat -c %Y "$1" 2> /dev/null || stat -f %m "$1" 2> /dev/null; }
started=$(mtime "$dir/params")
stream="$dir/stream.jsonl"
has_jq=0
command -v jq > /dev/null 2>&1 && has_jq=1

mmss() {
  local age=$1
  [ "$age" -ge 0 ] || age=0
  printf '%02d:%02d' $((age / 60)) $((age % 60))
}

size_of() { { wc -c 2> /dev/null < "$stream" || echo 0; } | tr -d ' '; }

# The complete lines between two byte offsets of the stream.
lines_between() {
  [ "$2" -gt "$1" ] || return 0
  # tail may receive SIGPIPE when another event arrives beyond the slice.
  tail -c +$(($1 + 1)) "$stream" 2> /dev/null | head -c $(($2 - $1)) || [ "$?" -eq 141 ]
}

seen=$(cat "$dir/watch.seen" 2> /dev/null || echo 0)
[[ $seen =~ ^[0-9]+$ ]] || seen=0
[ "$seen" -le "$(size_of)" ] || seen=0
scanned=$seen

# Shared by the reporter and the check that starts the batching window.
message_filter='def message($engine):
  if $engine == "codex" then
    select(.type == "item.completed") | .item | objects | select(.type == "agent_message") | .text
  elif $engine == "agy" then
    .step_update | objects | select(.step_type == "agent_response") | .text_delta
  else .text end | strings;'

# Moves scanned past complete lines and succeeds when they contain a message.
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
  if [ "$has_jq" -eq 1 ]; then
    printf '%s' "$complete" | jq -Ren --arg engine "$engine" "$message_filter
      any(inputs | fromjson? | objects | message(\$engine); test(\"\\\\S\"))" > /dev/null 2>&1
  else
    printf '%s' "$complete" | raw_messages > /dev/null
  fi
}

# With no jq, recognize the event shapes and keep the JSON escaped, as written.
raw_messages() {
  case "$engine" in
    codex) grep -E '"type"[[:space:]]*:[[:space:]]*"item[.]completed"' | grep -E '"type"[[:space:]]*:[[:space:]]*"agent_message"' ;;
    agy) grep -E '"step_type"[[:space:]]*:[[:space:]]*"agent_response"' | grep -E '"text_delta"[[:space:]]*:[[:space:]]*"[^"]' ;;
    *) grep -E '"text"[[:space:]]*:[[:space:]]*"[^"]' ;;
  esac
}

raw_commands() {
  case "$engine" in
    codex) grep -E '"type"[[:space:]]*:[[:space:]]*"command_execution"' ;;
    agy) grep -E '"tool_name"[[:space:]]*:[[:space:]]*"run_command"' ;;
    *) return 0 ;;
  esac
}

# The snapshot is bounded, and tagged with the cursor it describes. A watcher
# upgrading an already watched job reconstructs the snapshot from that prefix
# once. An interrupted snapshot write cannot leave a half-written snapshot.
save_progress() {
  local path=$1
  printf '%s\n%s\n' "$scanned" "$2" > "$path.$$"
  mv -f "$path.$$" "$path"
}

json_report() {
  local path="$dir/watch.progress.json" at=0 previous='{}' result
  if [ -r "$path" ]; then
    {
      IFS= read -r at
      IFS= read -r previous
    } < "$path"
  fi
  result=$(
    set -o pipefail
    {
      if [ "$at" = "$seen" ]; then
        printf '%s\n' "$previous"
      else
        printf '{}\n'
        lines_between 0 "$seen"
      fi
      printf '%s\n' '--watch-report-start--'
      lines_between "$seen" "$scanned"
    } | jq -Rnr --arg engine "$engine" --arg terminal "$1" "$message_filter"'
      def trimmed: gsub("^\\s+|\\s+$"; "");
      def cut($max): if length > $max then .[:$max] + " [cut]" else . end;
      def message_list: {messages: [], count: 0};
      def record_message($step; $text):
        if $step != null and .messages[-1].step == $step then
          .messages[-1].text |= (. + $text | cut(1000))
        elif ($text | test("\\S")) then
          .messages = ((.messages + [{step: $step, text: ($text | cut(1000))}])[-3:])
          | .count += 1
        else . end;
      def record_command($key; $text; $running; $exit):
        .command_seen = true
        | .recent.command = {
            key: $key,
            text: (if $text == "" and .recent.command.key == $key then .recent.command.text // "" else $text end
                   | gsub("\\s+"; " ") | trimmed | cut(240)),
            running: $running,
            exit: $exit
          };
      def record($ev):
        .events += 1
        | ($ev.step_update | objects // {}) as $step
        | ($ev.item | objects // {}) as $item
        | ($ev | message($engine) // null) as $text
        | if $text != null then
            (if $engine == "agy" then $step.step_index else null end) as $index
            | .recent |= record_message($index; $text)
            | .fresh |= record_message($index; $text)
          elif $engine == "codex" and $item.type == "command_execution" then
            (if $ev.type == "item.completed" then .commands += 1 else . end)
            | record_command($item.id;
                (($item.command // "") | (capture("^\\S*bash -l?c \u0027(?<c>[\\s\\S]*)\u0027$").c // .));
                $ev.type != "item.completed"; $item.exit_code)
          elif $engine == "codex" and $ev.type == "item.completed" and $item.type == "file_change" then
            .edits += ($item.changes // [] | length)
          elif $engine == "agy" and $step.step_type == "tool" and $step.tool_name == "run_command" then
            (if $step.state == "DONE" then .commands += 1 else . end)
            | record_command($step.step_index; ($step.tool_info.parameters.CommandLine // ""); $step.state != "DONE";
                (($step.tool_info.output // "") | capture("exited with code (?<x>-?[0-9]+)").x // null))
          elif $engine == "agy" and $step.step_type == "tool" and $step.state == "DONE"
               and ($step.tool_name // "" | test("^(edit|write|replace|create)_?file")) then
            .edits += 1
          else . end;
      def reset_counts: {fresh: message_list, events: 0, commands: 0, edits: 0, command_seen: false};
      def print_messages:
        if length == 0 then empty
        else .[].text | trimmed | split("\n")[] | "  " + . end;
      def print_command($fresh):
        if . == null or .text == "" then "last observed command: none recorded"
        elif .running and $fresh then "now running: \(.text)"
        elif .running then "last observed command: \(.text) (running)"
        elif $fresh then "last command: \(.text) (exit \(.exit // "?"))"
        else "last observed command: \(.text) (exit \(.exit // "?"))" end;

      (input | fromjson? // {}) as $previous
      | reduce inputs as $line (
          {recent: ($previous + {count: 0} | .messages //= [])} + reset_counts;
          if $line == "--watch-report-start--" then . + reset_counts
          else reduce ($line | fromjson? | objects) as $event (.; record($event)) end
        )
      | (.recent | del(.count) | @json),
        "\($engine): \(.events) new events, \(.fresh.count) new worker messages",
        (if .fresh.count > 0 and $terminal == "" then "worker said:", (.fresh.messages | print_messages)
         elif (.recent.messages | length) > 0 then "latest worker messages:", (.recent.messages | print_messages)
         else "worker messages: none recorded" end),
        ((.command_seen and $terminal == "") as $fresh | .recent.command | print_command($fresh)),
        "\(.commands) commands, \(.edits) edits since the last report"
    ' | tr -d '\r\000'
  ) || return 1
  save_progress "$path" "${result%%$'\n'*}"
  printf '%s\n' "${result#*$'\n'}"
}

raw_report() {
  local path="$dir/watch.progress.raw" at=0 previous="" new messages command
  if [ -r "$path" ]; then
    IFS= read -r at < "$path"
    [ "$at" != "$seen" ] || previous=$(tail -n +2 "$path")
  fi
  if [ "$at" != "$seen" ]; then previous=$(lines_between 0 "$seen"); fi
  new=$(lines_between "$seen" "$scanned")
  messages=$(printf '%s\n%s\n' "$previous" "$new" | raw_messages | tail -n 3 | cut -b 1-300)
  command=$(printf '%s\n%s\n' "$previous" "$new" | raw_commands | tail -n 1 | cut -b 1-300)
  save_progress "$path" "$messages"$'\n'"$command"
  printf '%s: %s new events (raw JSON)\n' "$engine" "$(printf '%s\n' "$new" | awk 'NF {n++} END {print n+0}')"
  if [ -n "$new" ]; then
    printf '%s\n' "$new" | tail -n 3 | cut -b 1-300 | sed 's/^/  /'
  fi
  if [ -n "$messages" ]; then
    printf 'latest worker messages (raw JSON):\n%s\n' "$messages"
  else
    echo 'worker messages: none recorded'
  fi
  if [ -n "$command" ]; then
    printf 'last observed command (raw JSON):\n%s\n' "$command"
  else
    echo 'last observed command: none recorded'
  fi
}

report() {
  local now updated age='none yet'
  now=$(date +%s)
  if [ -s "$stream" ] && updated=$(mtime "$stream"); then
    age="$(mmss $((now - updated))) ago"
  fi
  printf 'Elapsed: %s | Last stream update: %s\n' "$(mmss $((now - started)))" "$age"
  if [ "$has_jq" -eq 0 ] || ! json_report "${1:-}"; then raw_report; fi
  echo "$scanned" > "$dir/watch.seen.$$"
  mv -f "$dir/watch.seen.$$" "$dir/watch.seen"
}

timeout_diagnostics() {
  local head=unavailable paths=unavailable
  if [ -n "$cwd" ]; then
    head=$(timeout -k 1 4 git -C "$cwd" rev-parse --verify HEAD 2> /dev/null) || head=unavailable
    paths=$(
      set -o pipefail
      GIT_OPTIONAL_LOCKS=0 timeout -k 1 4 git -C "$cwd" status --porcelain --untracked-files=all 2> /dev/null \
        | awk 'NF {n++} END {print n+0}'
    ) || paths=unavailable
  fi
  printf 'HEAD: %s\nChanged paths: %s\n' "$head" "$paths"
  if [ -s "$dir/stderr.log" ]; then
    printf 'stderr tail:\n'
    tail -c 4000 "$dir/stderr.log" | tail -n 20
    printf '\n'
  fi
}

due=
while true; do
  if [ -f "$dir/exit" ]; then
    scan || true
    code=$(tr -d '[:space:]' < "$dir/exit")
    if [ "$code" = 124 ]; then
      report terminal
      timeout_diagnostics
    else
      report
    fi
    echo "DONE exit $code"
    echo "--- final message ---"
    cat "$dir/last.txt" 2> /dev/null || echo "(no last.txt)"
    exit 0
  fi
  if [ $(($(date +%s) - started)) -gt $((timeout_sec + 120)) ]; then
    scan || true
    report terminal
    timeout_diagnostics
    echo "STALE: no exit file $((timeout_sec + 120))s after the job started"
    exit 0
  fi
  if [ -z "$due" ] && scan; then due=$((SECONDS + batch)); fi
  if { [ -n "$due" ] && [ "$SECONDS" -ge "$due" ]; } || [ $((SECONDS - begin)) -ge "$max" ]; then
    if scan && [ -z "$due" ]; then due=$SECONDS; fi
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
