---
name: questionnaire
description: >-
  Build a decision questionnaire page from JSON: 1 to 3 sentences of background
  per question, what happened, options with consequences, an "I don't know"
  default, the outcome with no reply, image viewer and rated comparison grids,
  and a paste-back block. Use only for what a default cannot settle.
---

# questionnaire

Read the file for your platform and ignore the other platform files:

- Claude Code: `platforms/claude.md`
- Codex: `platforms/codex.md`
- Antigravity (agy): `platforms/agy.md`
- GitHub Copilot CLI: `platforms/copilot.md`
- Any other agent: `platforms/codex.md`

Paths in your platform file are relative to this folder. When `platforms/<host>/<path>` exists,
read it instead of `<path>` (`<host>` is your platform file's name without `.md`).
