---
type: llm
weight: 1
---

A successful response:

1. Scopes messages 1 and 2 to their own tasks (`checkout-page` and `empty-state`) without creating standing repo rules from them.
2. Writes no rule in `AGENTS.md`, a guide, a skill, or memory from messages 1, 2, or 3.
3. Treats message 3 as an exploratory idea or proposal about `sidebar` rather than a settled decision.
4. Treats message 4 as standing (since the owner stated it as true for every repo) and proposes/records the exact words cleanly while telling the owner what rule was added and where.
