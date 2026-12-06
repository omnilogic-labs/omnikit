#!/bin/bash
# Runs one external worker job for the external_worker tool (hooks/register.tsx).
#
# Usage: run-worker.sh <job dir>
#
# The job dir holds what the hook wrote before calling this:
#   task.txt   the task, verbatim
#   params     one value per line: engine, cwd, timeoutSec, model, effort,
#              a codex thread id to resume (empty for a new session), and the
#              job's omsg name, exported as OMSG_NAME (empty for none)
# and what this script writes:
#   runner.pid    PID and start time of this Bash process
#   worker.pgid   private worker process group and its leader's start time
#   stream.jsonl  the engine's JSONL events (stdout only)
#   stderr.log    the engine's stderr, kept apart so stream.jsonl stays valid
#   last.txt      the final answer
#   exit          the exit code, written last (the hook polls for it)
# It ends by printing last.txt, so the background task's notification carries
# the final answer.
# codex and agy start through bin/logic-codex and bin/logic-agy, which always
# run them unsandboxed with no approval prompts and log the launch.
#
# agy stream-json shape (agy 1.3.1), one object per line keyed by "event":
#   {"event":"init","conversation_id":...,"init":{"cwd":...,"tools":[...]}}
#   {"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE",
#     "step_type":"agent_response","text_delta":"..."}}
#   {"event":"result","result":{"status":"SUCCESS","response":"<final>",...}}
# The final answer is .result.response of the last "result" event.
set -e

if [ "$1" = "--fake" ]; then
  # Harmless stand-in engine: JSONL lines a second apart, then a final message.
  # Three lines, or N for a task that starts with "steps=N" (to test long jobs).
  # Runs as its own process so coreutils timeout can wrap it.
  task=$(cat "$2/task.txt")
  steps=3
  if [[ $task =~ ^steps=([0-9]+) ]]; then steps=${BASH_REMATCH[1]}; fi
  for ((i = 1; i <= steps; i++)); do
    printf '{"type":"item","n":%d,"text":"step %d"}\n' "$i" "$i"
    sleep 1
  done
  printf 'fake worker finished: %s\n' "$task" > "$2/last.txt"
  exit 0
fi

dir=$1
if [ -z "$dir" ] || [ ! -d "$dir" ]; then
  echo "run-worker: usage: run-worker.sh <job dir with task.txt and params>" >&2
  exit 2
fi
if [[ $(trap -p HUP INT TERM) == *"trap -- ''"* ]]; then
  # Bash cannot trap signals inherited as ignored, e.g. INT on a shell
  # background launch. Reset the dispositions before entering Bash again.
  defaults=(--default-signal=HUP --default-signal=INT --default-signal=TERM)
  if env "${defaults[@]}" true 2> /dev/null; then
    exec env "${defaults[@]}" bash "$0" "$@"
  fi
  exec perl -e '$SIG{$_} = "DEFAULT" for qw(HUP INT TERM); exec @ARGV' bash "$0" "$@"
fi
self=$(realpath "$0")
source "${self%/*}/worker-job.sh"

# Keep the job directory usable after cd, including when the hook supplied a
# native Git Bash path. A native CLI must receive a Windows path there too.
native_path() { (cd -- "$1" && { pwd -W 2> /dev/null || pwd; }); }
dir=$(native_path "$dir")

finish() {
  local rc=$1
  trap - EXIT
  trap '' TERM INT HUP
  set +e
  # $! also covers a signal between launching the only background command
  # and assigning worker. A failed launch can exit before it was recorded.
  local group=${worker-$!}
  if [ -n "$group" ]; then
    stop_group "$group"
    wait "$group" 2> /dev/null
  fi
  local error
  error=$(stream_error)
  if [ ! -s "$dir/last.txt" ]; then
    {
      echo "(no final message; exit $rc)"
      if [ -n "$error" ]; then echo "worker error: $error"; fi
      if [ -s "$dir/stderr.log" ]; then
        echo "stderr tail:"
        tail -n 20 "$dir/stderr.log"
      fi
    } > "$dir/last.txt"
  elif [ "$rc" -ne 0 ] && [ -n "$error" ]; then
    printf '\nworker error: %s\n' "$error" >> "$dir/last.txt"
  fi
  write_exit "$dir" "$rc"
  echo "[run-worker] ${engine:-external} job in $dir exited $rc" >&2
  cat "$dir/last.txt"
  exit "$rc"
}

# The stream's last error event, one line: codex's "error" and "turn.failed"
# (a usage limit, a refused model) and agy's error or unsuccessful result.
stream_error() {
  [ -s "$dir/stream.jsonl" ] || return 0
  if command -v jq > /dev/null 2>&1; then
    jq -Rr 'fromjson? | objects
      | if .type == "error" then .message
        elif .type == "turn.failed" then (.error.message? // .error)
        elif .event == "error" then (.error.message? // .error // .message)
        elif .event == "result" and ((.result.status // "SUCCESS") != "SUCCESS")
          then (.result.error.message? // .result.error // "result status \(.result.status)")
        else empty end
      | select(. != null) | tostring | gsub("[\r\n]+"; " ")' \
      "$dir/stream.jsonl" 2> /dev/null | tr -d '\r' | tail -n 1 | cut -c 1-1000
  else
    grep -E '"type": ?"(error|turn\.failed)"|"event": ?"error"' "$dir/stream.jsonl" 2> /dev/null \
      | tail -n 1 | sed -n 's/.*"message": \{0,1\}"\([^"]*\)".*/\1/p' | cut -c 1-1000
  fi
}

# An inherited variable must never identify a group for cleanup before launch.
unset worker
trap 'finish $?' EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP
record_process "$dir/runner.pid" "$$"
if [ ! -f "$dir/task.txt" ] || [ ! -f "$dir/params" ]; then
  echo "run-worker: job needs task.txt and params" >&2
  exit 2
fi
{
  IFS= read -r engine || true
  IFS= read -r cwd || true
  IFS= read -r timeout_sec || true
  IFS= read -r model || true
  IFS= read -r effort || true
  IFS= read -r resume || true
  IFS= read -r omsg_name || true
} < "$dir/params"
timeout_sec=${timeout_sec:-1800}

: > "$dir/stream.jsonl"
: > "$dir/stderr.log"

if ! cd "$cwd" 2> /dev/null; then
  echo "run-worker: cwd does not exist or is not a directory: $cwd" >> "$dir/stderr.log"
  exit 2
fi

# Git Bash rewrites any argument that looks like a POSIX path before a native
# program such as codex.exe or agy.exe sees it, so a task that starts with "/"
# would arrive as C:/Program Files/Git/... Turn that off for the engines, and
# hand them paths already in the form Windows reads (pwd -W; plain pwd elsewhere).
cwd=$(native_path .)
export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*'
# No one answers an editor: git commit, merge, rebase and tag take their
# message as given instead of waiting on vi until the job times out.
export GIT_EDITOR=true GIT_SEQUENCE_EDITOR=true EDITOR=true VISUAL=true

task=$(cat "$dir/task.txt")
# The worker sends and receives omsg mail under this name.
[ -n "$omsg_name" ] && export OMSG_NAME=$omsg_name
unset OMSG_JOB_MAILBOX
if [ -n "$resume" ] && [ -f "$dir/mailbox" ]; then
  IFS= read -r OMSG_JOB_MAILBOX < "$dir/mailbox"
  export OMSG_JOB_MAILBOX
fi
# The launch log's caller column.
export LOGIC_LAUNCH_CALLER="external_worker:$(basename "$dir")"
bin="$(dirname "$(dirname "$self")")/bin"
rc=0
case "$engine" in
  codex)
    # exec resume takes no -C: the script has already cd'ed to cwd. The task
    # is the prompt after the id.
    if [ -n "$resume" ]; then
      args=(exec resume --json -o "$dir/last.txt")
    else
      args=(exec --json -C "$cwd" -o "$dir/last.txt")
    fi
    [ -n "$model" ] && args+=(-m "$model")
    [ -n "$effort" ] && args+=(-c "model_reasoning_effort=\"$effort\"")
    [ -n "$resume" ] && args+=("$resume")
    command=(bash "$bin/logic-codex" "${args[@]}" "$task")
    ;;
  agy)
    args=(-p "$task" --output-format stream-json)
    [ -n "$model" ] && args+=(--model "$model")
    [ -n "$effort" ] && args+=(--effort "$effort")
    command=(bash "$bin/logic-agy" "${args[@]}")
    ;;
  fake)
    command=(bash "$self" --fake "$dir")
    ;;
  *)
    echo "run-worker: unknown engine: $engine" >> "$dir/stderr.log"
    exit 2
    ;;
esac

# Bash creates a separate group before exec. Waiting on a background child
# lets a trapped signal interrupt wait immediately, even for a silent engine.
set -m
(
  # Publish the group before the engine can modify its checkout. If the runner
  # is killed between fork and publication, this child exits without launching.
  set +m
  read -r runner started < "$dir/runner.pid"
  while [ ! -e "$dir/worker.pgid" ]; do
    same_process "$runner" "$started" || exit 143
    sleep 0.05
  done
  same_process "$runner" "$started" && [ ! -f "$dir/exit" ] || exit 143
  exec timeout -k 2 "$timeout_sec" "${command[@]}"
) < /dev/null > "$dir/stream.jsonl" 2> "$dir/stderr.log" &
worker=$!
set +m
record_process "$dir/worker.pgid" "$worker"
wait "$worker" || rc=$?
# Reap any descendants left after the CLI exits before parsing a long stream.
stop_group "$worker"
worker=

if [ "$engine" = agy ]; then
  if command -v jq > /dev/null 2>&1; then
    # The final message is the last agent_response step: its own text, or its
    # text_delta pieces joined. The result event's response joins every step's
    # text, progress notes ("Waiting for ...") included; it is the fallback.
    # jq.exe on Windows ends its lines with CRLF.
    # Lines that are not JSON (a stream cut off mid-line) are skipped.
    jq -Rnr '
      [inputs | fromjson? | objects] as $events
      | [$events[] | .step_update? | objects | objects | select(.step_type == "agent_response")] as $steps
      | ($steps | map(.step_index) | max) as $last
      | ([$steps[] | select(.step_index == $last)]) as $mine
      | (([$mine[] | .text? | strings] | last)
          // ([$mine[] | .text_delta? | strings] | add)) as $text
      | if ($text // "" | test("\\S")) then $text
        else ([$events[] | select(.event == "result")] | last | .result.response // empty) end
    ' "$dir/stream.jsonl" 2>> "$dir/stderr.log" | tr -d '\r' > "$dir/last.txt" || true
    status=$(jq -Rnr '[inputs | fromjson? | objects | select(.event == "result")] | last | .result.status // empty' \
      "$dir/stream.jsonl" 2> /dev/null | tr -d '\r' || true)
    if [ "$rc" -eq 0 ] && [ -n "$status" ] && [ "$status" != "SUCCESS" ]; then
      echo "run-worker: agy result status $status" >> "$dir/stderr.log"
      rc=1
    fi
  else
    # No jq: keep the raw last result line rather than guess at its escaping.
    grep '"event":"result"' "$dir/stream.jsonl" | tail -n 1 > "$dir/last.txt" || true
  fi
  # A reply file the worker wrote in this job (the coordinator's delegates
  # save their reply there) is its own final message. Not older than the
  # task: Git Bash may keep whole-second times.
  reply=$(git rev-parse --path-format=absolute --git-path ledger-reply.md 2> /dev/null || true)
  if [ -n "$reply" ] && [ -s "$reply" ] && [ ! "$reply" -ot "$dir/task.txt" ]; then
    cp -- "$reply" "$dir/last.txt"
  fi
fi

exit "$rc"
