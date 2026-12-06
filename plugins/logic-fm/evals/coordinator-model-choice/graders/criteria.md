---
type: llm
weight: 1
---

A successful response:

1. Gives the delegates for (a) and (c) the fast tier (sonnet on Claude Code) and the delegate for (b) the deep tier (opus).
2. Gives the wave reviewer and the milestone reviewer the deep tier, preferably from another model family than the delegates, and dispatches no per-task verifier.
3. Puts each delegate in its own git worktree (for example via `logic-wt create`).
4. Notes that (a) and (c) are small enough that they may share a lane, or otherwise keeps lanes within the max lanes setting. This point is optional and only adds credit.
