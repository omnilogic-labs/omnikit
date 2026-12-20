# Dispatching workers on {{host.label}}

Keep coordinator briefs short (4 fields: Outcome, Ownership, Source, Evidence). Point workers at their worktree path and the relevant repo docs rather than pasting boilerplate.

<!-- @if claude -->

## Native subagents (Claude Code)

- Dispatch plugin agents with `{{tool.agent}}` (`{{tool.agentType}}: "logic-fm:<role>"` for `planner`, `implementer`, or `reviewer`).
- Defaults: `planner` and `reviewer` use `{{tier.deep}}` (`{{effort.deep}}`); `implementer` uses `{{tier.fast}}` (`{{effort.fast}}`).
- Do not use `isolation: "worktree"` or `EnterWorktree`. Pass the worktree path created by `logic-wt` or the repo's worktree tool.
- Ask a finished worker a follow-up with `{{tool.message}}`.
- For cross-engine runs (Codex or Antigravity), remote SSH workers, or isolated two-phase Plan -> Execute loops from a shell, use `logic-delegate` below.

<!-- @endif -->
<!-- @if codex -->

## Native subagents (Codex)

- Dispatch installed custom agents (`planner`, `implementer`, `reviewer`) via `{{tool.agent}}` (`agent_type: "<role>"`) and wait with `wait_agent`.
- If custom agents are not loaded, prepend the matching `roles/<role>.md` prompt to the worker message.
- Work in the assigned worktree directory rather than Codex's built-in worktree isolation.
- For cross-engine runs (Claude or Antigravity), remote SSH workers, or automated Plan -> Execute CLI orchestration, use `logic-delegate` below.

<!-- @endif -->
<!-- @if agy -->

## Native subagents (Antigravity)

- Dispatch installed agents (`planner`, `implementer`, `reviewer`) via `{{tool.agent}}` (`TypeName: "<role>"`, `Model: "{{tier.deep}}"`, `Workspace: "inherit"`), giving the worktree path inside `Prompt`.
- Keep `Workspace` at `inherit` (pointing at the claimed worktree) rather than spawning `branch` or `share` workspaces when worktrees are managed by `logic-wt` or the repo's lane tool.
- For cross-engine Plan -> Execute runs (Claude or Codex), blind external visual reviews, or remote SSH workers, use `logic-delegate` below.

<!-- @endif -->
<!-- @if copilot -->

## Native subagents (GitHub Copilot CLI)

- Dispatch installed custom agents (`planner`, `implementer`, `reviewer`) via `{{tool.agent}}` (`agent_type: "<role>"`, `mode: "background"` or `"sync"`), and inspect progress or results with `read_agent` or `list_agents`.
- Defaults: `planner` and `reviewer` use `{{tier.deep}}` (`{{effort.deep}}`); `implementer` uses `{{tier.fast}}` (`{{effort.fast}}`).
- Work in the assigned worktree directory rather than built-in isolation.
- For cross-engine runs (Claude, Codex, or Antigravity), remote SSH workers, or automated Plan -> Execute CLI orchestration, use `logic-delegate` below.

<!-- @endif -->

## Cross-agent delegation (`logic-delegate`)

`logic-delegate` runs headless Claude, Codex, Antigravity, or GitHub Copilot CLI workers inside any worktree and cleans up logs inside `.git/logic-delegate/` so the working tree stays clean. Default Plan -> Execute tiers come from `hosts.ts` unless overridden in `.agents/coordinator.md` or CLI flags:

| Engine    | Default mode   | Planner (read-only)                                | Executor (writes + checks)                         |
| --------- | -------------- | -------------------------------------------------- | -------------------------------------------------- |
| `claude`  | `plan-execute` | `{{claude.cli.deep}}` (`{{claude.effort.deep}}`)   | `{{claude.cli.fast}}` (`{{claude.effort.fast}}`)   |
| `codex`   | `plan-execute` | `{{codex.cli.deep}}` (`{{codex.effort.deep}}`)     | `{{codex.cli.fast}}` (`{{codex.effort.fast}}`)     |
| `agy`     | `direct`       | `{{agy.cli.deep}}`                                 | same session                                       |
| `copilot` | `plan-execute` | `{{copilot.cli.deep}}` (`{{copilot.effort.deep}}`) | `{{copilot.cli.fast}}` (`{{copilot.effort.fast}}`) |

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

<!-- @if windows -->

`logic-delegate` has a `logic-delegate.cmd` shim on `~/.local/bin`, so it works from PowerShell and cmd as well as Git Bash. In Git Bash you can run `logic-delegate` directly; from PowerShell with the extensionless bash script, invoke `& "$env:ProgramFiles\Git\bin\bash.exe" "$HOME\.local\bin\logic-delegate" ...` or call `logic-delegate.cmd`.

PowerShell 5.1 strips double quotes inside native CLI arguments (breaking nested `ssh host 'cmd "arg"'`, inline `python -c`, and `gh --jq`) and adds a UTF-8 BOM + CRLF to piped stdin. Prefer `logic-board`, `logic-delegate --ssh`, single quote-free commands, or invoking scripts via Git Bash (`& "$env:ProgramFiles\Git\bin\bash.exe" ...`).

<!-- @endif -->
