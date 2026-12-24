---
name: logic-delegate
description: Run Claude, Codex, Antigravity (agy) or Copilot CLI headless on a written brief, in a directory on this machine or over SSH.
---

`logic-delegate` starts another agent's CLI on a brief, waits for it, and prints the end of what it said. `logic-delegate --help` lists the options.

```bash
logic-delegate --engine codex --worktree /path/to/checkout --brief-file brief.md
```

- The other agent runs with every permission prompt turned off, and Codex and Antigravity with their sandbox off too. `--read-only` stops it editing files.
- Each run uses up the usage limit of the account that CLI is signed in to.
- Antigravity's model names include the effort, as in `gemini-4-neon-xhigh`, so `--effort` isn't needed there. `agy models` lists them.
- The brief and the full output are kept in `logic-delegate/` inside the git directory. In a linked worktree that is `.git/worktrees/<name>/`, which goes when the worktree is removed.
- `--ssh` needs key login, because it can't answer a password prompt, and `logic-delegate` installed on the other machine.
