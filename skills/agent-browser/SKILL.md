---
name: agent-browser
description: Drives Chrome through the agent-browser CLI to open sites, fill forms, click, screenshot, scrape, test web apps and log in. Beyond one or two commands, send a browser-buddy subagent a written brief instead, when one exists. browser-buddy and bughunter drive the CLI themselves.
---

# agent-browser

Read the file for your platform and ignore the other platform files:

- Claude Code: `platforms/claude.md`
- Codex: `platforms/codex.md`
- Antigravity (agy): `platforms/agy.md`
- Any other agent: `platforms/codex.md`

Paths in your platform file are relative to this folder. When `platforms/<host>/<path>` exists,
read it instead of `<path>` (`<host>` is your platform file's name without `.md`).
