# Dispatching workers on GitHub Copilot CLI

Keep coordinator briefs short (4 fields: Outcome, Ownership, Source, Evidence). Point workers at their worktree path and the relevant repo docs rather than pasting boilerplate.

## Native subagents (GitHub Copilot CLI)

- Dispatch installed custom agents (`planner`, `implementer`, `reviewer`) via `task` (`agent_type: "<role>"`, `mode: "background"` or `"sync"`), and inspect progress or results with `read_agent` or `list_agents`.
- Defaults: `planner` and `reviewer` use `gpt-5.3-codex` (`xhigh`); `implementer` uses `claude-sonnet-5.5` (`high`).
- Work in the assigned worktree directory rather than built-in isolation.
- For cross-engine runs (Claude, Codex, or Antigravity), remote SSH workers, or automated Plan -> Execute CLI orchestration, use `logic-delegate` below.

## Cross-agent delegation (`logic-delegate`)

`logic-delegate` runs headless Claude, Codex, Antigravity, or GitHub Copilot CLI workers inside any worktree and cleans up logs inside `.git/logic-delegate/` so the working tree stays clean. Default Plan -> Execute tiers come from `hosts.ts` unless overridden in `.agents/coordinator.md` or CLI flags:

| Engine    | Default mode   | Planner (read-only)       | Executor (writes + checks)   |
| --------- | -------------- | ------------------------- | ---------------------------- |
| `claude`  | `plan-execute` | `opus` (`high`)           | `sonnet` (`high`)            |
| `codex`   | `plan-execute` | `gpt-6.3-astra` (`xhigh`) | `gpt-6.2-sol` (`high`)       |
| `agy`     | `direct`       | `gemini-4-neon-xhigh`     | same session                 |
| `copilot` | `plan-execute` | `gpt-5.3-codex` (`xhigh`) | `claude-sonnet-5.5` (`high`) |

Examples:

```bash
# Two-phase heavy-plan -> light-execute inside a claimed worktree
logic-delegate --engine claude --worktree /path/to/lane --brief-file brief.md
logic-delegate --engine codex --worktree /path/to/lane --brief-file brief.md
logic-delegate --engine copilot --worktree /path/to/lane --brief-file brief.md

# Single-loop direct execution (visual/3D iteration or sighted review)
logic-delegate --engine agy --mode direct --worktree /path/to/lane --brief-file brief.md

# Read-only cross-engine review (disallows edits without stopping in plan mode)
logic-delegate --engine copilot --read-only --worktree /path/to/lane --brief-file review.md

# Remote execution over batch-mode SSH when another workstation owns builds/GPU
logic-delegate --ssh user@host --engine codex --worktree /remote/path/to/lane --brief-file brief.md
```

`--read-only` runs direct mode without write permissions across all engines (avoiding Copilot's `--mode plan` plan-authoring stop during reviews).

On Windows (Git Bash):

`logic-delegate` has a `logic-delegate.cmd` shim on `~/.local/bin`, so it works from PowerShell and cmd as well as Git Bash. In Git Bash you can run `logic-delegate` directly; from PowerShell with the extensionless bash script, invoke `& "$env:ProgramFiles\Git\bin\bash.exe" "$HOME\.local\bin\logic-delegate" ...` or call `logic-delegate.cmd`.

PowerShell 5.1 strips double quotes inside native CLI arguments (breaking nested `ssh host 'cmd "arg"'`, inline `python -c`, and `gh --jq`) and adds a UTF-8 BOM + CRLF to piped stdin. Prefer `logic-board`, `logic-delegate --ssh`, single quote-free commands, or invoking scripts via Git Bash (`& "$env:ProgramFiles\Git\bin\bash.exe" ...`).
