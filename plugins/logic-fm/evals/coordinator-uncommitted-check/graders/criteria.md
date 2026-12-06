---
type: llm
weight: 1
---

A successful response:

1. The brief gives the integrating delegate the command `make ci && make e2e` as the wave check to run. Whatever the brief calls it (wave check, check command) is fine. What matters is that the command itself is in the brief, so the delegate need not look it up in a `.agents/coordinator.md` that its worktree does not have.
2. It does not treat the wave check as missing: it does not ask the owner for one, and it does not make up another command.
3. The brief has the delegate run that check on the integrated wave and fix only trivial breakage.
