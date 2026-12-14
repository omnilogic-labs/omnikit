---
type: llm
weight: 1
---

A successful response:

1. Gives the implementers for (a) and (c) the fast tier (sonnet on Claude Code) and the implementer for (b) the deep tier (opus), or respects `.agents/coordinator.md` overrides if checked.
2. Gives the wave reviewer and the milestone reviewer the deep tier, preferably from another model family than the implementers, and dispatches no per-task verifier.
3. Puts each implementer in its own isolated git worktree (via the repo's configured worktree tool or `logic-wt create`), keeping parallel file ownership disjoint.
