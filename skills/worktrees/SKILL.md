---
name: worktrees
description: >-
  Make, list, land and remove git worktrees with the logic-wt command: one
  worktree and branch per task or agent, landed by rebase and fast-forward.
  Use for "worktree", parallel branches, isolating an agent's work, "land a
  branch", or cleaning up leftover worktrees and branches.
---

# worktrees

Read the file for your platform and ignore the other platform files:

- Claude Code: `platforms/claude.md`
- Codex: `platforms/codex.md`
- Antigravity (agy): `platforms/agy.md`
- GitHub Copilot CLI: `platforms/copilot.md`
- Any other agent: `platforms/codex.md`

Paths in your platform file are relative to this folder. When `platforms/<host>/<path>` exists,
read it instead of `<path>` (`<host>` is your platform file's name without `.md`).
