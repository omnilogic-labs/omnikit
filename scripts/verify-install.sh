#!/bin/bash
# Verify that Claude Code, Codex, agy, and Copilot CLI see the logic-fm skills.
#
#   bash scripts/verify-install.sh          deterministic checks only
#   bash scripts/verify-install.sh --ask    also ask each tool's model
#   bash scripts/verify-install.sh --kit essentials   check a kit install
#
# Deterministic checks: the build is fresh (bun run build:check),
# install.sh --check, the Claude Code marketplace and plugin list, its cached
# plugin copy against the clone (claude-plugin-cache), the skills,
# agents, and plugin in Claude Code's system/init event,
# the skill and agent links Codex, agy, and Copilot read (into dist/codex,
# dist/agy, dist/copilot), copilot skill list when copilot is on PATH,
# logic-browser on PATH, and for the full kit logic-wt, logic-delegate, and logic-board on PATH.
#
# --kit <name> checks an install made with install.sh --kit <name>: the
# logic-fm-<name> plugin, and only that kit's skills and agents.
#
# --ask runs one prompt per tool (claude, codex, agy, copilot) and checks that
# each answer names every skill. It costs a few model calls and up to a few minutes.
#
# Status goes to stderr. stdout gets one TSV line per check
# (pass|fail|skip, check name, detail) and a final "summary" line.
# Exits 0 only when no check fails.
set -e

REPO_ROOT="$(cd "$(dirname "$(realpath "$0")")/.." && pwd -P)"
source "$REPO_ROOT/scripts/link-path.sh"
PLUGIN_DIR="$REPO_ROOT/plugins/logic-fm"
NS="logic-fm"
PLUGIN_ID="$NS@omnikit"
AGENTS_SKILLS_DIR="$HOME/.agents/skills"

# macOS does not ship GNU timeout. Bound long model ask calls cleanly.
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
CODEX_SKILLS_DIR="${CODEX_HOME:-$HOME/.codex}/skills"
CODEX_AGENTS_DIR="${CODEX_HOME:-$HOME/.codex}/agents"
AGY_SKILLS_DIR="$HOME/.gemini/config/skills"
AGY_AGENTS_DIR="$HOME/.gemini/config/agents"
CODEX_HOOKS="${CODEX_HOME:-$HOME/.codex}/hooks.json"
AGY_HOOKS="$HOME/.gemini/config/hooks.json"
SRC="$REPO_ROOT/src"
DIST="$REPO_ROOT/dist"
ASK_TIMEOUT=300

ASK=false
KIT=""
n_pass=0
n_fail=0
n_skip=0

usage() {
  sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//' >&2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --ask) ASK=true ;;
    --kit)
      KIT="${2:-}"
      shift
      ;;
    --kit=*) KIT="${1#--kit=}" ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      echo "error: unknown option $1" >&2
      usage
      exit 1
      ;;
  esac
  shift
done

say() { echo "$*" >&2; }
has() { command -v "$1" > /dev/null 2>&1; }

[ "$KIT" = full ] && KIT=""
INSTALL_ARGS=()
if [ -n "$KIT" ]; then
  NS="logic-fm-$KIT"
  PLUGIN_ID="$NS@omnikit"
  PLUGIN_DIR="$REPO_ROOT/plugins/$NS"
  INSTALL_ARGS=(--kit "$KIT")
  if [ ! -f "$PLUGIN_DIR/.claude-plugin/plugin.json" ]; then
    say "error: no kit named $KIT ($PLUGIN_DIR/.claude-plugin/plugin.json not found)"
    exit 1
  fi
fi

if ! has jq; then
  say "error: jq not found. Install it (Windows: winget install jqlang.jq, then open a new shell)."
  exit 1
fi

# Native jq defaults to CRLF, leaving a stray CR in command substitutions.
if has cygpath; then
  jq() { command jq --binary "$@"; }
fi

# result <pass|fail|skip> <check> <detail>
result() {
  printf '%s\t%s\t%s\n' "$1" "$2" "$3"
  case "$1" in
    pass) n_pass=$((n_pass + 1)) ;;
    fail) n_fail=$((n_fail + 1)) ;;
    skip) n_skip=$((n_skip + 1)) ;;
  esac
  # When stdout is the terminal too, the TSV line already shows there.
  [ -t 1 ] || say "  $1  $2: $3"
}

# The main checkout, even when this runs from a git worktree. The installed
# marketplace should point here.
MAIN_ROOT="$REPO_ROOT"
common="$(cd "$REPO_ROOT" && git rev-parse --path-format=absolute --git-common-dir 2> /dev/null || true)"
if [ -n "$common" ]; then
  MAIN_ROOT="$(cd "$common/.." && pwd -P)"
fi

# Profiles are shared across checkouts. Exercise this worktree's installer and
# host registrations in a fresh profile. --ask uses the signed-in live profile.
if [ "$MAIN_ROOT" != "$REPO_ROOT" ] && ! $ASK; then
  bash_exe="$BASH"
  if has cygpath; then bash_exe="$(cygpath -w "$bash_exe")"; fi
  cd "$REPO_ROOT"
  exec bun scripts/verify-worktree.ts "$bash_exe" "${INSTALL_ARGS[@]}"
fi

# A kit's plugin tree holds exactly its skills and agents; the whole plugin
# carries every source skill and agent.
catalog="$SRC"
[ -z "$KIT" ] || catalog="$PLUGIN_DIR"
COPILOT_DIR="${COPILOT_HOME:-$HOME/.copilot}"
if [ -n "${COPILOT_HOME:-}" ] && has cygpath; then
  COPILOT_DIR="$(cygpath -u "$COPILOT_HOME")"
fi
COPILOT_SKILLS_DIR="$COPILOT_DIR/skills"
COPILOT_AGENTS_DIR="$COPILOT_DIR/agents"
SKILLS=()
AGENTS=()
CODEX_AGENTS=()
AGY_AGENTS=()
COPILOT_AGENTS=()
for dir in "$catalog/skills"/*; do
  [ -d "$dir" ] && SKILLS+=("${dir##*/}")
done
for file in "$catalog/agents"/*.md; do
  [ -f "$file" ] || continue
  name="${file##*/}"
  name="${name%.md}"
  AGENTS+=("$name")
  # Only agents whose hosts: list includes this host are linked there.
  hosts="$(awk '/^---$/{f++; next} f==1 && /^hosts:/' "$SRC/agents/$name.md")"
  if [ -z "$hosts" ] || grep -qw codex <<< "$hosts"; then CODEX_AGENTS+=("$name"); fi
  if [ -z "$hosts" ] || grep -qw agy <<< "$hosts"; then AGY_AGENTS+=("$name"); fi
  if [ -z "$hosts" ] || grep -qw copilot <<< "$hosts"; then COPILOT_AGENTS+=("$name"); fi
done

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT

# missing_from <file> <prefix> <name...>: prints each <prefix><name> that does
# not appear in <file>, comma separated.
missing_from() {
  local file="$1" prefix="$2" name out=()
  shift 2
  for name in "$@"; do
    grep -qF -- "$prefix$name" "$file" || out+=("$prefix$name")
  done
  local IFS=,
  echo "${out[*]}"
}

# json_list <prefix> <name...>: a JSON array of <prefix><name> strings.
json_list() {
  local prefix="$1"
  shift
  printf '%s\n' "$@" | sed "s/^/$prefix/" | jq -R . | jq -sc .
}

check_build() {
  say ""
  say "Build"
  if ! has bun; then
    result fail build-fresh "bun not on PATH"
    return 0
  fi
  if (cd "$REPO_ROOT" && bun run --silent build:check > "$SCRATCH/build.txt" 2> /dev/null); then
    result pass build-fresh "generated trees match src/"
  else
    result fail build-fresh "$(tr '\n' ';' < "$SCRATCH/build.txt") run: bun run build"
  fi
}

check_install() {
  say ""
  say "install.sh --check"
  if bash "$REPO_ROOT/install.sh" --check "${INSTALL_ARGS[@]}" > "$SCRATCH/check.tsv" 2> /dev/null; then
    result pass install-check "no missing, stale, legacy, or nested entries"
  else
    result fail install-check "$(tr '\t\n' ' ;' < "$SCRATCH/check.tsv")"
  fi
}

check_claude() {
  say ""
  say "Claude Code"
  if ! has claude; then
    result skip claude "claude not on PATH"
    return 0
  fi

  local path stale init
  path="$(claude plugin marketplace list --json 2> /dev/null | jq -r '.[] | select(.name == "omnikit") | .path // .installLocation // empty')"
  # On Windows claude prints D:\x\y; compare it in this shell's /d/x/y form.
  if [ -n "$path" ] && has cygpath; then path="$(cygpath -u "$path")"; fi
  if [ "$path" = "$MAIN_ROOT" ]; then
    result pass claude-marketplace "omnikit -> $path"
  else
    result fail claude-marketplace "omnikit points at '${path:-nothing}', expected $MAIN_ROOT"
  fi

  claude plugin list --json 2> /dev/null > "$SCRATCH/plugins.json" || echo '[]' > "$SCRATCH/plugins.json"
  if jq -e --arg id "$PLUGIN_ID" 'any(.[]; .id == $id and .enabled == true)' < "$SCRATCH/plugins.json" > /dev/null; then
    result pass claude-plugin "$PLUGIN_ID enabled"
  else
    result fail claude-plugin "$PLUGIN_ID not installed or not enabled"
  fi
  stale="$(jq -r --arg id "$PLUGIN_ID" '[.[] | select((.id | endswith("@omnikit")) and .id != $id) | .id] | join(",")' < "$SCRATCH/plugins.json")"
  if [ -z "$stale" ]; then
    result pass claude-stale-plugins "none"
  else
    result fail claude-stale-plugins "$stale"
  fi

  # The system/init event lists what the session actually loaded. It comes
  # before the model answers, so the prompt only needs to be trivial.
  (cd "$REPO_ROOT" && run_limited "$ASK_TIMEOUT" claude -p "Reply with the single word OK." \
    --output-format stream-json --verbose --no-session-persistence < /dev/null 2> /dev/null) \
    > "$SCRATCH/claude.jsonl" || true
  init="$SCRATCH/init.json"
  jq -c 'select(.type == "system" and .subtype == "init")' < "$SCRATCH/claude.jsonl" 2> /dev/null | head -1 > "$init" || true
  if [ ! -s "$init" ]; then
    result fail claude-init "no system/init event from claude -p"
    return 0
  fi

  local want_skills want_agents
  want_skills="$(json_list "$NS:" "${SKILLS[@]}")"
  want_agents="$(json_list "$NS:" "${AGENTS[@]}")"

  local missing dups extra
  missing="$(jq -r --argjson w "$want_skills" '$w - .skills | join(",")' < "$init")"
  extra="$(jq -r --arg ns "$NS:" '[.skills[] | select(startswith($ns))] | length' < "$init")"
  if [ -z "$missing" ]; then
    result pass claude-skills "$extra $NS: skills"
  else
    result fail claude-skills "missing $missing"
  fi

  missing="$(jq -r --argjson w "$want_agents" '$w - .agents | join(",")' < "$init")"
  extra="$(jq -r --arg ns "$NS:" '[.agents[] | select(startswith($ns))] | length' < "$init")"
  if [ -z "$missing" ]; then
    result pass claude-agents "$extra $NS: agents"
  else
    result fail claude-agents "missing $missing"
  fi

  # An unprefixed copy means a legacy link in ~/.claude is still loading.
  dups="$(jq -r --argjson s "$(json_list "" "${SKILLS[@]}" "${AGENTS[@]}")" \
    '[(.skills + .agents)[] | select(. as $n | any($s[]; . == $n))] | unique | join(",")' < "$init")"
  if [ -z "$dups" ]; then
    result pass claude-duplicates "no unprefixed copies"
  else
    result fail claude-duplicates "unprefixed: $dups"
  fi

  local loaded=""
  if jq -e --arg id "$PLUGIN_ID" 'any(.plugins[]; .source == $id)' < "$init" > /dev/null; then
    loaded="$(jq -r --arg id "$PLUGIN_ID" 'first(.plugins[] | select(.source == $id) | .path)' < "$init")"
    if [ -n "$loaded" ] && has cygpath; then loaded="$(cygpath -u "$loaded")"; fi
    result pass claude-init-plugin "loaded from $loaded"
  else
    result fail claude-init-plugin "$PLUGIN_ID not loaded"
  fi
  check_claude_cache "$loaded"
}

# check_claude_cache <loaded-path>: Claude Code's cached copy of the plugin
# (installPath in installed_plugins.json) holds the same files as the clone:
# tracked and untracked files git does not ignore, as install.sh compares
# them. Current builds load a local marketplace's plugin in place, from the
# clone; then a differing copy only matters to older builds and is noted.
check_claude_cache() {
  local loaded="$1" file="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/plugins/installed_plugins.json"
  local cache diff=() f here
  cache="$(jq -r --arg id "$PLUGIN_ID" '(.plugins[$id] // []) | map(select(.scope == "user")) | first | .installPath // empty' < "$file" 2> /dev/null || true)"
  if [ -n "$cache" ] && has cygpath; then cache="$(cygpath -u "$cache")"; fi
  if [ -z "$cache" ]; then
    result fail claude-plugin-cache "$PLUGIN_ID has no installPath in $file (run: bash install.sh)"
    return 0
  fi
  while IFS= read -r f; do
    [ -f "$PLUGIN_DIR/$f" ] || continue
    cmp -s "$PLUGIN_DIR/$f" "$cache/$f" || diff+=("$f")
  done < <(cd "$PLUGIN_DIR" && git ls-files --cached --others --exclude-standard . 2> /dev/null | sort -u)
  here="$(cd "$PLUGIN_DIR" && pwd -P)"
  [ -n "$loaded" ] && loaded="$(cd "$loaded" 2> /dev/null && pwd -P || echo "$loaded")"
  if [ "${#diff[@]}" -eq 0 ]; then
    result pass claude-plugin-cache "$cache matches the clone"
  elif [ "$loaded" = "$here" ] || [ "$loaded" = "$MAIN_ROOT/${PLUGIN_DIR#"$REPO_ROOT"/}" ]; then
    result pass claude-plugin-cache "loaded in place from $loaded; $cache differs in ${diff[*]} (older builds load it; run: bash install.sh)"
  else
    result fail claude-plugin-cache "$cache differs from the clone in ${diff[*]} (run: bash install.sh)"
  fi
}

# check_links <check> <dir> <tree>: <dir> holds one link per skill, each into
# the generated <tree> (dist/codex, dist/agy, or dist/copilot), and no SKILL.md below a
# skill's top level.
check_links() {
  local check="$1" dir="$2" tree="$3" name bad=() nested
  for name in "${SKILLS[@]}"; do
    [ -L "$dir/$name" ] && [ "$dir/$name" -ef "$tree/skills/$name" ] || bad+=("$name")
  done
  if [ "${#bad[@]}" -eq 0 ]; then
    result pass "$check" "${#SKILLS[@]} links in $dir"
  else
    result fail "$check" "missing or wrong in $dir: ${bad[*]}"
  fi

  nested="$(for name in "${SKILLS[@]}"; do
    find -L "$dir/$name" -mindepth 2 -name SKILL.md 2> /dev/null
  done | wc -l)"
  if [ "$nested" -eq 0 ]; then
    result pass "$check-nested" "no nested SKILL.md files"
  else
    result fail "$check-nested" "$nested nested SKILL.md files (run: bash install.sh)"
  fi
}

# check_agent_links <check> <dir> <tree> <ext> <name...>: <dir> holds a link
# <name><ext> into <tree>/agents for each agent.
check_agent_links() {
  local check="$1" dir="$2" tree="$3" ext="$4" name bad=()
  shift 4
  for name in "$@"; do
    [ -L "$dir/$name$ext" ] && [ "$dir/$name$ext" -ef "$tree/agents/$name$ext" ] || bad+=("$name$ext")
  done
  if [ "${#bad[@]}" -eq 0 ]; then
    result pass "$check" "$# links in $dir"
  else
    result fail "$check" "missing or wrong in $dir: ${bad[*]}"
  fi
}

check_codex_agy() {
  local entry n=0
  say ""
  say "Codex and agy skill and agent links"
  if has codex || [ -d "$CODEX_AGENTS_DIR" ]; then
    check_links codex-links "$AGENTS_SKILLS_DIR" "$DIST/codex"
    check_agent_links codex-agent-links "$CODEX_AGENTS_DIR" "$DIST/codex" .toml "${CODEX_AGENTS[@]}"
  else
    result skip codex-links "codex not on PATH"
  fi

  for entry in "$CODEX_SKILLS_DIR"/*; do
    [ -L "$entry" ] || continue
    case "$(link_path "$entry")" in "$MAIN_ROOT"/* | "$REPO_ROOT"/*) n=$((n + 1)) ;; esac
  done
  if [ "$n" -eq 0 ]; then
    result pass codex-legacy-links "none in $CODEX_SKILLS_DIR"
  else
    result fail codex-legacy-links "$n in $CODEX_SKILLS_DIR"
  fi

  if has agy || [ -d "$AGY_SKILLS_DIR" ]; then
    check_links agy-links "$AGY_SKILLS_DIR" "$DIST/agy"
    check_agent_links agy-agent-links "$AGY_AGENTS_DIR" "$DIST/agy" .md "${AGY_AGENTS[@]}"
  else
    result skip agy-links "agy not on PATH"
  fi
}

check_copilot() {
  say ""
  say "GitHub Copilot CLI skill and agent links"
  if ! has copilot && [ ! -d "$COPILOT_SKILLS_DIR" ] && [ ! -d "$COPILOT_AGENTS_DIR" ]; then
    result skip copilot-links "copilot not on PATH"
    return 0
  fi
  check_links copilot-links "$COPILOT_SKILLS_DIR" "$DIST/copilot"
  check_agent_links copilot-agent-links "$COPILOT_AGENTS_DIR" "$DIST/copilot" .agent.md "${COPILOT_AGENTS[@]}"

  if ! has copilot; then
    result skip copilot-skills "copilot not on PATH"
    return 0
  fi
  local copilot_home_env="" rc=0 failed missing
  if [ -n "${COPILOT_HOME:-}" ]; then
    copilot_home_env="$COPILOT_HOME"
    if has cygpath; then copilot_home_env="$(cygpath -w "$COPILOT_HOME")"; fi
  fi
  if [ -n "$copilot_home_env" ]; then
    COPILOT_HOME="$copilot_home_env" copilot skill list < /dev/null > "$SCRATCH/copilot-skills.txt" 2>&1 || rc=$?
  else
    copilot skill list < /dev/null > "$SCRATCH/copilot-skills.txt" 2>&1 || rc=$?
  fi
  if [ "$rc" -ne 0 ]; then
    result fail copilot-skills "copilot skill list exited $rc: $(tr '\r\n' ' ' < "$SCRATCH/copilot-skills.txt")"
    return 0
  fi
  failed="$(grep -ic 'failed to load' "$SCRATCH/copilot-skills.txt" || true)"
  missing="$(missing_from "$SCRATCH/copilot-skills.txt" "" "${SKILLS[@]}")"
  if [ "$failed" -gt 0 ]; then
    result fail copilot-skills "$failed 'failed to load' line(s): $(grep -i 'failed to load' "$SCRATCH/copilot-skills.txt" | tr '\r\n' ' ')"
  elif [ -n "$missing" ]; then
    result fail copilot-skills "missing $missing"
  else
    result pass copilot-skills "${#SKILLS[@]} skills listed by copilot skill list"
  fi
}

# check_hook_file <check> <file> <jq-filter>: the hooks file holds one omsg
# entry per expected event (the filter prints the omsg commands, one per line).
check_hook_file() {
  local check="$1" file="$2" filter="$3" n=$(($# - 3)) got want
  if [ ! -f "$file" ]; then
    result fail "$check" "$file missing (run: bash install.sh)"
    return 0
  fi
  got="$(jq -r "$filter" < "$file" 2> /dev/null | tr -d '\r' | sort | tr '\n' ' ')"
  want="$(printf '%s\n' "${@:4}" | sort | tr '\n' ' ')"
  if [ "$got" = "$want" ]; then
    result pass "$check" "$n omsg entries in $file"
  else
    result fail "$check" "omsg entries in $file are: ${got:-none}"
  fi
}

# check_on_path <name> [file]: the command <name> resolves to the installed
# plugin's bin/<file> (default: <name>) in this repo, or in the main checkout
# from a worktree.
check_on_path() {
  local name="$1" file="${2:-$1}" found want
  want="$PLUGIN_DIR/bin/$file"
  found="$(command -v "$name" 2> /dev/null || true)"
  if [ -z "$found" ]; then
    result fail "$name-path" "$name not on PATH (is ~/.local/bin on PATH? run: bash install.sh)"
  elif [ "$found" -ef "$want" ] || [ "$found" -ef "$MAIN_ROOT/${PLUGIN_DIR#"$REPO_ROOT"/}/bin/$file" ]; then
    result pass "$name-path" "$found"
  else
    result fail "$name-path" "$found is not this repo's $name ($want)"
  fi
}

# logic-wt, logic-delegate, and logic-board (full kit only) and logic-browser (every kit that
# carries it) are on PATH as links into the installed plugin's bin/.
check_commands() {
  say ""
  say "Commands"
  if [ -n "$KIT" ]; then
    result skip logic-wt-path "kits do not carry logic-wt"
    result skip logic-delegate-path "kits do not carry logic-delegate"
    result skip logic-board-path "kits do not carry logic-board"
  else
    check_on_path logic-wt
    check_on_path logic-delegate
    check_on_path logic-board
  fi
  if [ -f "$PLUGIN_DIR/bin/logic-browser" ]; then
    check_on_path logic-browser
  else
    result skip logic-browser-path "this kit does not carry logic-browser"
  fi
}

QUESTION="List every skill you have discovered (and every subagent type, if you have any) whose name contains $NS or matches one of these: ${SKILLS[*]}. One per line, exactly as you see it. Then say whether any of them appears twice, with and without a prefix. Do not use tools."

# ask <check> <binary> <cmd...>: runs one model query from the repo root and
# checks that the answer names every skill.
ask() {
  local check="$1" bin="$2" out missing
  shift 2
  if ! has "$bin"; then
    result skip "$check" "$bin not on PATH"
    return 0
  fi
  out="$SCRATCH/$check.txt"
  say "  asking $bin (up to ${ASK_TIMEOUT}s)"
  if ! (cd "$REPO_ROOT" && run_limited "$ASK_TIMEOUT" "$@" < /dev/null > "$out" 2> "$out.err"); then
    result fail "$check" "$bin exited non-zero: $(tail -1 "$out.err")"
    return 0
  fi
  # claude --output-format json wraps the answer; show the text itself.
  if [ "$bin" = claude ]; then
    jq -r '.result // empty' < "$out" > "$out.text" 2> /dev/null || cp "$out" "$out.text"
    mv "$out.text" "$out"
  fi
  sed 's/^/    | /' "$out" >&2
  missing="$(missing_from "$out" "" "${SKILLS[@]}")"
  if [ -z "$missing" ]; then
    result pass "$check" "all ${#SKILLS[@]} skills named"
  else
    result fail "$check" "answer lacks $missing"
  fi
}

check_ask() {
  say ""
  say "Model queries"
  ask ask-claude claude claude -p "$QUESTION" --output-format json --no-session-persistence
  ask ask-codex codex codex exec --dangerously-bypass-approvals-and-sandbox "$QUESTION"
  ask ask-agy agy agy --dangerously-skip-permissions --mode accept-edits --settings '{"enableTerminalSandbox":false}' -p "$QUESTION"
  ask ask-copilot copilot copilot -p "$QUESTION" -s --stream off
}

say "Omnikit install verification"
say "Repo: $REPO_ROOT"
say "Expect ${#SKILLS[@]} skills (${SKILLS[*]}) and ${#AGENTS[@]} agents (${AGENTS[*]})"

check_build
check_install
check_claude
check_codex_agy
check_copilot
check_commands
$ASK && check_ask

printf 'summary\tpass=%d\tfail=%d\tskip=%d\n' "$n_pass" "$n_fail" "$n_skip"
say ""
if [ "$n_fail" -gt 0 ]; then
  say "FAILED: $n_fail check(s)"
  exit 1
fi
say "OK: $n_pass passed, $n_skip skipped"
