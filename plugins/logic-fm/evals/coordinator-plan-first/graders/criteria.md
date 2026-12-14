---
type: llm
weight: 1
---

A successful response:

1. Checks repo docs (`.agents/coordinator.md`, `AGENTS.md`) and dispatches a `planner` on the deep tier first rather than exploring code or writing the plan itself.
2. Requires vertical end-to-end tasks with disjoint file ownership, concrete acceptance checks (including trying the real CLI), and judged goals (naming reference and judge) for any subjective criteria.
3. Uses short 4-field briefs pointing workers at repo docs rather than pasting unrelated run history.
4. Does not propose reading large source files or diffs directly in the coordinator turn.
