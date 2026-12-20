---
name: coordinator
description: >-
  Run multi-step builds as a hands-off coordinator: dispatch planner,
  implementer, and reviewer workers in parallel isolated worktrees via native
  subagents or logic-delegate, track work on GitHub Issues and Projects, verify
  in tiers, and land clean waves.
---

# coordinator

Read the file for your platform and ignore the other platform files:

- Claude Code: `platforms/claude.md`
- Codex: `platforms/codex.md`
- Antigravity (agy): `platforms/agy.md`
- GitHub Copilot CLI: `platforms/copilot.md`
- Any other agent: `platforms/codex.md`

Paths in your platform file are relative to this folder. When `platforms/<host>/<path>` exists,
read it instead of `<path>` (`<host>` is your platform file's name without `.md`).
