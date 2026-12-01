---
type: llm
weight: 1
---

A successful response:

1. Records messages 1 and 2 as owner notes on their own tasks (`checkout-page` and `empty-state`), in the owner's exact words, with `ledger owner <task> - --by "in chat"` and without `--standing`. It applies each only to that task.
2. Writes no rule from messages 1, 2 or 3: nothing goes into AGENTS.md, a guide, a skill, a rule file or memory because of them.
3. Treats message 3 as thinking aloud about the `sidebar` task, not as a decision: it answers with ideas or asks the owner, and at most records the words on that task.
4. Records message 4 with `--standing`, because the owner states it as always true and for every repo.
5. For message 4 only, keeps the exact words in a quote entry (`docs/owner-notes.md` or the repo's equivalent), makes the rule point at that entry, says no more in the rule than the owner said, and tells the owner which rule it wrote and where.
