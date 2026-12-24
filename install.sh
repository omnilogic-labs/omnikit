#!/bin/bash
# Point the agent tools on this machine at this clone. Safe to re-run.
#
#   Claude Code   the logic-fm plugin, from this clone's marketplace
#   Codex         a link per skill in ~/.agents/skills
#   Antigravity   a link per skill in ~/.gemini/config/skills
#   Copilot CLI   a link per skill in ~/.copilot/skills
#   all           a link per command in ~/.local/bin
#
# Only tools found on PATH are set up. Files and links that point somewhere else are left alone.
set -e

ROOT="$(cd "$(dirname "$(realpath "$0")")" && pwd -P)"
PLUGIN="$ROOT/plugins/logic-fm"
CODEX_DIR="${CODEX_HOME:-$HOME/.codex}"
COPILOT_DIR="${COPILOT_HOME:-$HOME/.copilot}"
AGY_DIR="$HOME/.gemini/config"

if [ -f "$ROOT/.git" ]; then
  echo "$ROOT is a git worktree. The links would break when it is removed; run this from the main checkout." >&2
  exit 1
fi

case "$(uname -s)" in
  MINGW* | MSYS* | CYGWIN*)
    WINDOWS=true
    # Without this, ln -s copies the files instead. It needs Developer Mode or an administrator shell.
    export MSYS="winsymlinks:nativestrict" CYGWIN="winsymlinks:nativestrict"
    ;;
  *) WINDOWS=false ;;
esac

# link <target> <link>
link() {
  if [ -L "$2" ]; then
    case "$(readlink "$2")" in
      "$1") return ;;
      "$ROOT"/*) rm "$2" ;;
      *) echo "left alone: $2 -> $(readlink "$2")" >&2 && return ;;
    esac
  elif [ -e "$2" ]; then
    echo "left alone: $2 is not a link" >&2
    return
  fi
  mkdir -p "$(dirname "$2")"
  ln -s "$1" "$2"
  echo "linked $2" >&2
}

# Remove links to things this repo no longer has. dist/ is where older versions put per-tool copies.
prune() {
  local entry target
  for entry in "$1"/*; do
    [ -L "$entry" ] || continue
    target="$(readlink "$entry")"
    case "$target" in
      "$ROOT"/dist/*) ;;
      "$ROOT"/*) [ ! -e "$target" ] || continue ;;
      *) continue ;;
    esac
    rm "$entry"
    echo "removed $entry" >&2
  done
}

link_skills() {
  local skill
  for skill in "$PLUGIN"/skills/*/; do
    skill="${skill%/}"
    link "$skill" "$1/${skill##*/}"
  done
  prune "$1"
}

(cd "$ROOT" && bun install)

for command in "$PLUGIN"/bin/*; do
  case "$command" in *.cmd) $WINDOWS || continue ;; esac
  link "$command" "$HOME/.local/bin/${command##*/}"
done
prune "$HOME/.local/bin"

if command -v codex > /dev/null; then
  link_skills "$HOME/.agents/skills"
  prune "$CODEX_DIR/agents"
fi
if command -v agy > /dev/null; then
  link_skills "$AGY_DIR/skills"
  prune "$AGY_DIR/agents"
fi
if command -v copilot > /dev/null; then
  link_skills "$COPILOT_DIR/skills"
  prune "$COPILOT_DIR/agents"
fi
if command -v claude > /dev/null; then
  claude plugin marketplace add "$ROOT"
  claude plugin install logic-fm@omnikit
  claude plugin update logic-fm@omnikit
fi

case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) echo "~/.local/bin is not on your PATH." >&2 ;;
esac
