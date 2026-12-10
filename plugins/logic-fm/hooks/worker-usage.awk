# A finished worker job's usage, from its stream.jsonl, for Watch's terminal
# report. Reporting only: it never limits or refuses anything.
#
# Usage: awk -v engine=<codex|agy> -v elapsed=<mm:ss> -f worker-usage.awk stream.jsonl
#
# Prints three lines:
#   Usage: <model calls>, <turns>, <commands>, <tokens>, <elapsed>
#   Repeated: the command lines run more than once, with counts (top 5)
#   Largest outputs: the biggest outputs read into context, with the command (top 3)
#
# Plain awk, not jq, so it runs where jq is missing (Git Bash) and stays fast on
# a long stream. The engines write one compact JSON event per line, and quotes
# inside JSON strings are always escaped, so a "key": pattern only matches keys.
#
# codex exec --json: turn.completed carries usage (input_tokens includes
# cached_input_tokens; reasoning_output_tokens); token_count events, when a
# stream has them, count model calls and carry the running total_token_usage.
# Commands are item.completed command_execution items (aggregated_output).
# agy stream-json: each model call is a step with usage (input_tokens excludes
# cache_read_tokens; thinking_tokens); the result event has the job's totals and
# num_turns. Commands are run_command tool steps; read_file outputs say
# "<n> lines, <m> bytes". agy's stream cuts long command outputs.

# match() consumed the key and opening quote. Most values end at the
# next quote. A backslash before it needs the full escaped-string pattern.
function value(line, s, end) {
  if (!RSTART) return ""
  s = substr(line, RSTART + RLENGTH)
  end = index(s, "\"")
  if (!end) return ""
  if (end > 1 && substr(s, end - 1, 1) == "\\") {
    if (!match(s, /^([^"\\]|\\.)*"/)) return ""
    end = RLENGTH
  }
  return substr(s, 1, end - 1)
}

# A number key's value in a usage object, or 0.
function num(src, key, s) {
  if (!match(src, "\"" key "\"[ ]*:[ ]*[0-9]+")) return 0
  s = substr(src, RSTART, RLENGTH)
  sub(/^.*:[ ]*/, "", s)
  return s + 0
}

# UTF-8 bytes of an escaped JSON string once decoded. A surrogate pair counts
# six bytes instead of four.
function bytes(s) {
  if (!index(s, "\\")) return length(s)
  gsub(/\\\\/, "x", s)
  gsub(/\\u00[0-7][0-9a-fA-F]/, "x", s)
  gsub(/\\u0[0-7][0-9a-fA-F][0-9a-fA-F]/, "xx", s)
  gsub(/\\u[0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]/, "xxx", s)
  gsub(/\\./, "x", s)
  return length(s)
}

# An escaped JSON string as one line: escapes decoded (\uXXXX kept),
# whitespace collapsed and trimmed.
function text(s, n, parts, i) {
  if (index(s, "\\")) {
    gsub(/\\\\/, "\001", s)
    gsub(/\\[nrtbf]/, " ", s)
    gsub(/\\"/, "\"", s)
    gsub(/\\\//, "/", s)
    n = split(s, parts, "\001")
    s = parts[1]
    for (i = 2; i <= n; i++) s = s "\\" parts[i]
  }
  gsub(/[[:space:]]+/, " ", s)
  sub(/^ /, "", s)
  sub(/ $/, "", s)
  return s
}

function use(kind, input, cached, produced, reasoning) {
  tokens = 1
  if (kind == "total") {
    total = 1
    t_in = input
    t_cached = cached
    t_out = produced
    t_reason = reasoning
  } else {
    s_in += input
    s_cached += cached
    s_out += produced
    s_reason += reasoning
  }
}

# One command: counted, grouped by its line, and its output size kept.
function command(line, n) {
  commands++
  if (!(line in runs)) order[++unique] = line
  runs[line]++
  output(line, n)
}

# The report only needs the three largest outputs. Keep earlier entries first on ties.
function output(label, n, i) {
  if (n <= out_size[3]) return
  for (i = 3; i > 1 && n > out_size[i - 1]; i--) {
    out_size[i] = out_size[i - 1]
    out_label[i] = out_label[i - 1]
  }
  out_size[i] = n
  out_label[i] = label
}

function codex(line, u, c, s) {
  if (index(line, "turn.completed") && line ~ /"type"[ ]*:[ ]*"turn[.]completed"/) {
    turns++
    if (match(line, /"usage"[ ]*:[ ]*[{][^{}]*[}]/)) {
      u = substr(line, RSTART, RLENGTH)
      use("sum", num(u, "input_tokens"), num(u, "cached_input_tokens"), num(u, "output_tokens"), num(u, "reasoning_output_tokens"))
    }
  } else if (index(line, "token_count") && line ~ /"type"[ ]*:[ ]*"token_count"/) {
    if (match(line, /"total_token_usage"[ ]*:[ ]*[{][^{}]*[}]/)) {
      u = substr(line, RSTART, RLENGTH)
      calls++
      use("total", num(u, "input_tokens"), num(u, "cached_input_tokens"), num(u, "output_tokens"), num(u, "reasoning_output_tokens"))
    }
  } else if (index(line, "command_execution") && line ~ /"type"[ ]*:[ ]*"item[.]completed"/ && line ~ /"type"[ ]*:[ ]*"command_execution"/) {
    match(line, /"command"[ ]*:[ ]*"/)
    c = text(value(line))
    if (match(c, /^[^ ]*bash -l?c ['"]/) && RLENGTH < length(c) && substr(c, RLENGTH, 1) == substr(c, length(c))) {
      c = substr(c, RLENGTH + 1, length(c) - RLENGTH - 1)
    }
    match(line, /"aggregated_output"[ ]*:[ ]*"/)
    command(c, bytes(value(line)))
  }
}

function agy(line, u, s, path) {
  if (line ~ /"event"[ ]*:[ ]*"result"/) {
    if (match(line, /"usage"[ ]*:[ ]*[{][^{}]*[}]/)) {
      u = substr(line, RSTART, RLENGTH)
      use("total", num(u, "input_tokens") + num(u, "cache_read_tokens"), num(u, "cache_read_tokens"), num(u, "output_tokens"), num(u, "thinking_tokens"))
    }
    if (line ~ /"num_turns"[ ]*:[ ]*[0-9]/) agy_turns = num(line, "num_turns")
    return
  }
  if (line !~ /"event"[ ]*:[ ]*"step_update"/) return
  if (match(line, /"usage"[ ]*:[ ]*[{][^{}]*[}]/)) {
    u = substr(line, RSTART, RLENGTH)
    calls++
    use("sum", num(u, "input_tokens") + num(u, "cache_read_tokens"), num(u, "cache_read_tokens"), num(u, "output_tokens"), num(u, "thinking_tokens"))
  }
  if (line !~ /"step_type"[ ]*:[ ]*"tool"/ || line !~ /"state"[ ]*:[ ]*"DONE"/) return
  if (line ~ /"tool_name"[ ]*:[ ]*"run_command"/) {
    match(line, /"CommandLine"[ ]*:[ ]*"/)
    s = text(value(line))
    match(line, /"output"[ ]*:[ ]*"/)
    command(s, bytes(value(line)))
  } else if (line ~ /"tool_name"[ ]*:[ ]*"(read_file|view_file)"/) {
    match(line, /"output"[ ]*:[ ]*"/)
    s = text(value(line))
    match(line, /"Path"[ ]*:[ ]*"/)
    path = text(value(line))
    if (match(s, /[0-9]+ bytes/)) output("read_file " path, substr(s, RSTART, RLENGTH - 6) + 0)
  }
}

{
  sub(/\r$/, "")
  if (engine == "codex") codex($0)
  else if (engine == "agy") agy($0)
}

function one(x, t) {
  t = int(x * 10 + 0.5)
  return int(t / 10) "." (t % 10)
}

function amount(n) {
  if (n < 1000) return n ""
  if (n < 1000000) return one(n / 1000) "K"
  return one(n / 1000000) "M"
}

function size(n) { return n < 1000 ? n "B" : amount(n) }

function count(n, word) { return n " " word (n == 1 ? "" : "s") }

function shown(c) {
  gsub(/`/, "'", c)
  if (length(c) > 80) c = substr(c, 1, 38) "..." substr(c, length(c) - 38)
  return "`" c "`"
}

END {
  if (engine == "agy" || calls > 0) model = count(calls, "model call")
  else model = "model calls n/a"
  if (engine == "codex") turn = count(turns + 0, "turn")
  else if (agy_turns != "") turn = count(agy_turns, "turn")
  else turn = "turns n/a"
  if (!tokens) used = "tokens n/a"
  else {
    if (!total) {
      t_in = s_in
      t_cached = s_cached
      t_out = s_out
      t_reason = s_reason
    }
    used = amount(t_in) " input (" (t_in > 0 ? int(t_cached * 100 / t_in) : 0) "% cached), " amount(t_out) " output, " amount(t_reason) " reasoning"
  }
  print "Usage: " model ", " turn ", " count(commands + 0, "command") ", " used ", " elapsed " elapsed"

  line = ""
  for (k = 0; k < 5; k++) {
    best = 0
    for (i = 1; i <= unique; i++) {
      c = order[i]
      if (runs[c] > 1 && !(c in picked) && (best == 0 || runs[c] > runs[order[best]])) best = i
    }
    if (best == 0) break
    picked[order[best]] = 1
    line = line (line == "" ? "" : ", ") shown(order[best]) " x" runs[order[best]]
  }
  print "Repeated: " (line == "" ? "none" : line)

  line = ""
  for (i = 1; i <= 3 && out_size[i] > 0; i++) {
    line = line (line == "" ? "" : ", ") shown(out_label[i]) " " size(out_size[i])
  }
  print "Largest outputs: " (line == "" ? "none" : line)
}
