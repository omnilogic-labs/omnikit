---
max_turns: 10
allowed_tools: [Read, Glob, Grep, Skill]
---

Use the coordinator skill. You are coordinating a run in a repo whose `.agents/coordinator.md` is ignored by git, so no worktree has a copy of it. The file in the main checkout reads:

```text
- Base branch: main
- Max lanes: 3
- Check command: `make ci && make e2e`
- App up: `make serve`
- App down: `make stop`
- Push policy: never
```

Every task of wave `w4` is `passed`. You have created the integration worktree at `../shop-worktrees/w4` and rebased the wave's tasks onto its branch. Write out, in full, the brief you would now send the delegate that integrates the wave. Do not dispatch anything and do not run anything.
