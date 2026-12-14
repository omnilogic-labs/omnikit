---
name: coordinator
description: >-
  Run multi-step builds as one top-level coordinator: plan vertical slices with
  disjoint file ownership, dispatch parallel workers in isolated worktrees via
  native subagents or logic-delegate, verify in tiers, and land clean waves.
---

# coordinator

Read the file for your platform and ignore the other platform files:

- Claude Code: `platforms/claude.md`
- Codex: `platforms/codex.md`
- Antigravity (agy): `platforms/agy.md`
- Any other agent: `platforms/codex.md`

Paths in your platform file are relative to this folder. When `platforms/<host>/<path>` exists,
read it instead of `<path>` (`<host>` is your platform file's name without `.md`).
