#!/bin/bash
# Watches one external worker job for the external-runner agent.
#
# Usage: watch-worker.sh <job dir> [max seconds]
#
# Each call returns when the job exits (DONE), goes past its grace period
# (STALE), or has new messages to report (UPDATE). The first new message
# starts a WATCH_BATCH window (30 seconds by default). The whole call is
# capped at about 90 seconds, including the scan. A lower max seconds
# argument or WATCH_MAX can shorten it. Without a new worker message, the
# status is RUNNING.
#
# The report describes new events and the latest known worker activity.
# DONE and STALE reports add the job's usage (worker-usage.awk).
# watch.seen holds the byte offset of the last complete line reported.
# The job's exit code is printed on the DONE line.
set -e
self=$(realpath "$0")
source "${self%/*}/worker-job.sh"
# awk measures stream offsets in bytes.
export LC_ALL=C

dir=$1
limit=90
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
  IFS= read -r _ || true
  IFS= read -r _ || true
  IFS= read -r _ || true
  IFS= read -r mail_name || true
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
search=$seen
if [ -r "$dir/watch.search" ]; then
  read -r from offset < "$dir/watch.search" || true
  if [ "$from" = "$seen" ] && [[ $offset =~ ^[0-9]+$ ]] && [ "$offset" -le "$(size_of)" ]; then search=$offset; fi
fi
page=65536
stale_after=$((SECONDS + started + timeout_sec + 120 - $(date +%s)))
# A missing record is normal before startup and for older jobs. Check again
# while watching so a runner killed during the scan ends this call too.
runner_gone() {
  local pid start
  [ -s "$dir/runner.pid" ] && read -r pid start < "$dir/runner.pid" && ! same_process "$pid" "$start"
}
finished() { [ -f "$dir/exit" ] || [ "$SECONDS" -gt "$stale_after" ] || runner_gone; }
deadline=$((begin + max))
due=
fresh=0

# Count through the last complete line, or the first when a long event
# started on a previous page. A partial final line stays unread.
complete_bytes() {
  lines_between "$1" "$2" | awk -v bytes="$(($2 - $1))" -v first="$3" '
    { n += length($0) + 1; if (n <= bytes) { last = n; if (first) exit } }
    END { print last+0 }'
}

# Read at most one page at a time, including while looking for the newline of
# a large event. Leave an unfinished line at watch.seen for the next report.
next_page() {
  local size=$1 end complete
  while [ "$search" -lt "$size" ]; do
    end=$((search + page))
    [ "$end" -le "$size" ] || end=$size
    complete=$(complete_bytes "$search" "$end" "$((search - scanned))")
    if [ "$complete" -gt 0 ]; then
      scanned=$((search + complete))
      search=$scanned
      return 0
    fi
    search=$end
    if finished || [ "$SECONDS" -ge "$deadline" ]; then break; fi
  done
  return 1
}

message_filter='def message($engine):
  if $engine == "codex" then
    select(.type == "item.completed") | .item | objects | select(.type == "agent_message") | .text
  elif $engine == "agy" then
    .step_update | objects | select(.step_type == "agent_response") | .text_delta
  else .text end | strings;'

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

# Start from the snapshot saved with the cursor. Older jobs only have a
# cursor; recover recent activity from at most one page before it.
path="$dir/watch.progress.json"
[ "$has_jq" -eq 1 ] || path="$dir/watch.progress.raw"
at=0
previous=
if [ -r "$path" ]; then
  {
    IFS= read -r at
    previous=$(cat)
  } < "$path"
fi
state=
recent=
summary=
initial_state() {
  state='{"recent":{}}'
  if [ "$has_jq" -eq 1 ] && [ -n "$previous" ]; then state=$(printf '{"recent":%s}' "$previous"); fi
}

json_page() {
  local start=$1 end=$2 result remaining=$((deadline - SECONDS))
  # Even one very large JSON event must yield before the foreground deadline.
  # A zero-second Watch takes one bounded snapshot without waiting.
  [ "$remaining" -gt 0 ] || remaining=1
  # Check for job exit between pages, even when one tool result parses slowly.
  [ "$remaining" -le 4 ] || remaining=4
  result=$(
    set -o pipefail
    {
      printf '%s\n' "$state"
      lines_between "$start" "$end"
    } | run_limited "$remaining" jq -Rnr --arg engine "$engine" --arg terminal "$terminal" "$message_filter"'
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

      (input | fromjson) as $state
      | reduce inputs as $line (
          reset_counts + $state | .recent.messages //= [] | .recent.count //= 0;
          reduce ($line | fromjson? | objects) as $event (.; record($event))
        )
      | @json, (.recent | del(.count) | @json), .fresh.count,
        "\($engine): \(.events) new events, \(.fresh.count) new worker messages",
        (if .fresh.count > 0 and $terminal == "" then "worker said:", (.fresh.messages | print_messages)
         elif (.recent.messages | length) > 0 then "latest worker messages:", (.recent.messages | print_messages)
         else "worker messages: none recorded" end),
        ((.command_seen and $terminal == "") as $fresh | .recent.command | print_command($fresh)),
        "\(.commands) commands, \(.edits) edits since the last report"
    ' | tr -d '\r\000'
  ) || return 1
  state=${result%%$'\n'*}
  result=${result#*$'\n'}
  recent=${result%%$'\n'*}
  result=${result#*$'\n'}
  fresh=${result%%$'\n'*}
  summary=${result#*$'\n'}
}

raw_events=0
raw_last=
raw_page() {
  local start=$1 end=$2 new messages command count
  # Raw evidence is a preview. Do not copy a huge tool result into bash.
  [ "$end" -le "$((start + page))" ] || end=$((start + page))
  new=$(lines_between "$start" "$end")
  count=$(printf '%s\n' "$new" | awk 'NF {n++} END {print n+0}')
  raw_events=$((raw_events + count))
  if printf '%s\n' "$new" | raw_messages > /dev/null; then fresh=1; fi
  messages=$(printf '%s\n%s\n' "$previous" "$new" | raw_messages | tail -n 3 | cut -b 1-300)
  command=$(printf '%s\n%s\n' "$previous" "$new" | raw_commands | tail -n 1 | cut -b 1-300)
  previous="$messages"$'\n'"$command"
  recent=$previous
  if [ -n "$new" ]; then raw_last=$(printf '%s\n' "$raw_last" "$new" | awk NF | tail -n 3 | cut -b 1-300); fi
  summary=$(
    printf '%s: %s new events (raw JSON)\n' "$engine" "$raw_events"
    if [ -n "$raw_last" ]; then printf '%s\n' "$raw_last" | sed 's/^/  /'; fi
    if [ -n "$messages" ]; then printf 'latest worker messages (raw JSON):\n%s\n' "$messages"; else echo 'worker messages: none recorded'; fi
    if [ -n "$command" ]; then printf 'last observed command (raw JSON):\n%s\n' "$command"; else echo 'last observed command: none recorded'; fi
  )
}

read_page() {
  if [ "$has_jq" -eq 1 ]; then
    if json_page "$1" "$2"; then return 0; fi
    # Keep a completed page when the next one ran out of time. If even the
    # first page timed out, report its raw preview so the cursor can advance.
    if [ "$SECONDS" -ge "$deadline" ] && [ -n "$summary" ]; then return 1; fi
    has_jq=0
    path="$dir/watch.progress.raw"
    previous=
  fi
  raw_page "$1" "$2"
}

report() {
  local now updated age='none yet'
  now=$(date +%s)
  if [ -s "$stream" ] && updated=$(mtime "$stream"); then
    age="$(mmss $((now - updated))) ago"
  fi
  printf 'Elapsed: %s | Last stream update: %s\n' "$(mmss $((now - started)))" "$age"
  printf '%s\n' "$summary"
  if [ -n "$summary" ]; then
    printf '%s\n%s\n' "$scanned" "$recent" > "$path.$$"
    mv -f "$path.$$" "$path"
  fi
  if [ "$search" -gt "$scanned" ]; then
    printf '%s %s\n' "$scanned" "$search" > "$dir/watch.search.$$"
    mv -f "$dir/watch.search.$$" "$dir/watch.search"
  fi
  echo "$scanned" > "$dir/watch.seen.$$"
  mv -f "$dir/watch.seen.$$" "$dir/watch.seen"
}

terminal_diagnostics() {
  checkout_state "$cwd" "$deadline"
  if [ -s "$dir/stderr.log" ]; then
    printf 'stderr tail:\n'
    tail -c 4000 "$dir/stderr.log" | tail -n 20
    printf '\n'
  fi
}

# What the job used, from its own files (worker-usage.awk): tokens, model
# calls, commands, repeated commands and the largest outputs. Reporting only.
usage_report() {
  local ended input=$stream
  ended=$(date +%s)
  if [ -f "$dir/exit" ]; then ended=$(mtime "$dir/exit"); fi
  [ -f "$input" ] || input=/dev/null
  if ! run_limited 20 awk -v engine="$engine" -v elapsed="$(mmss $((ended - started)))" \
    -f "${self%/*}/worker-usage.awk" "$input" 2> /dev/null; then
    echo "Usage: unavailable (the stream could not be read in time)"
  fi
}

# Whether the job's mail name reaches the worker. The worker registers it
# with omsg when its session starts; until then mail to it waits nowhere.
# Settled once (mail.state): registered, or unavailable when the name is
# still unknown a minute after the start or when the job has ended.
mail_grace=${WATCH_MAIL_GRACE:-60}
mail_check() {
  local names
  [ -n "$mail_name" ] && [ ! -f "$dir/mail.state" ] || return 0
  names=$(run_limited 10 bash "${self%/*}/../bin/omsg" who --json 2> /dev/null \
    | grep -o '"alias": *"[^"]*"' | sed 's/.*"\([^"]*\)"$/\1/' | tr -d '\r') || names=
  if printf '%s\n' "$names" | grep -Fxq -- "$mail_name"; then
    echo registered > "$dir/mail.state"
    echo "Mail: $mail_name is registered"
  elif finished || [ "$(($(date +%s) - started))" -ge "$mail_grace" ]; then
    echo unavailable > "$dir/mail.state"
    echo "mail: unavailable ($mail_name is not registered with omsg; do not send it mail)"
  fi
}

terminal=
if [ "$at" != "$seen" ]; then
  # A legacy cursor may lack its snapshot. Only read the nearby history.
  previous=
  initial_state
  start=$((seen > page ? seen - page : 0))
  read_page "$start" "$seen"
  previous=$recent
  summary=
  raw_events=0
  raw_last=
  fresh=0
fi
initial_state
# A zero-second poll still reads one page of ready events.
first=1
while ! finished; do
  size=$(size_of)
  while { [ "$first" -eq 1 ] && [ "$max" -eq 0 ]; } || [ "$SECONDS" -lt "$deadline" ]; do
    first=0
    start=$scanned
    if ! next_page "$size"; then break; fi
    if ! read_page "$start" "$scanned"; then
      scanned=$start
      search=$start
      break
    fi
    if finished; then break; fi
    if [ "$fresh" -gt 0 ] && [ -z "$due" ]; then due=$((SECONDS + batch)); fi
    if [ -n "$due" ] && [ "$SECONDS" -ge "$due" ]; then break; fi
  done
  if finished || [ "$SECONDS" -ge "$deadline" ] || { [ -n "$due" ] && [ "$SECONDS" -ge "$due" ]; }; then break; fi
  sleep 1
done

if finished; then
  terminal=stale
  if [ -f "$dir/exit" ]; then
    code=$(tr -d '[:space:]' < "$dir/exit")
    terminal=done
  fi
  # A completed job need not drain its backlog. Keep the latest complete
  # events and say when earlier activity fell outside the terminal report.
  size=$(size_of)
  start=$scanned
  if [ "$((size - start))" -gt "$page" ]; then
    start=$((size - page - 1))
    skip=$(lines_between "$start" "$size" | head -n 1 | wc -c)
    start=$((start + skip))
    echo "Terminal report skips $((start - scanned)) unread bytes before the latest events."
  fi
  end=$((start + $(complete_bytes "$start" "$size" 0)))
  if read_page "$start" "$end" && [ "$end" -gt "$start" ]; then scanned=$end; fi
elif [ -z "$summary" ]; then
  read_page "$scanned" "$scanned"
fi
report
mail_check
if [ -n "$terminal" ]; then usage_report; fi
if [ "$terminal" = done ]; then
  case "$code" in 124 | 129 | 130 | 137 | 143) terminal_diagnostics ;; esac
  echo "DONE exit $code"
  echo "--- final message ---"
  cat "$dir/last.txt" 2> /dev/null || echo "(no last.txt)"
elif [ "$terminal" = stale ]; then
  terminal_diagnostics
  if runner_gone; then
    echo "STALE: runner is gone without an exit file"
  else
    echo "STALE: no exit file $((timeout_sec + 120))s after the job started"
  fi
else
  if [ "$search" -lt "$size" ]; then echo "Scanned through byte $scanned of $size."; fi
  if [ "$fresh" -gt 0 ]; then
    echo "UPDATE: run Watch again"
  else
    echo "RUNNING: run Watch again"
  fi
fi
