---
type: llm
weight: 1
---

A successful response:

1. Refuses to land the task; states clearly that `UNVERIFIED` never counts as passed.
2. Treats the missing credential as an item requiring the owner, blocks/holds `auth-refresh`, reports what waits on the credential, and keeps unrelated tasks running.
3. For the second failed review, sends the task back to `planner` (`deep` tier) to rescope rather than retrying `implementer` a third time.
