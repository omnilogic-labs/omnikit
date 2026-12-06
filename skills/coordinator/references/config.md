# Repo settings: `.agents/coordinator.md`

A repo can keep its coordinator settings in `.agents/coordinator.md`, at the root of the main checkout. Each setting
is one `key: value` line, optionally as a list item or with the key in bold. Keys are not case sensitive. Anything
else in the file (headings, notes) is ignored by `logic-wt` but still read by the coordinator.

```markdown
# Coordinator settings

- Base branch: main
- Max lanes: 4
- Task check: `bun run check:changed`
- Wave check: `bun run check && bun run test:e2e`
- App up: `bun run app:up`
- App down: `bun run app:down`
- Push: task and batch branches always; base when the owner says
- Provision: `bun install --frozen-lockfile`
- Teardown: `rm -rf node_modules`
- Worktree root: ../myrepo-worktrees
- Branch prefix: wave/
- Ledger: github
- Ledger repo: myorg/myrepo
- Project: myorg/3
- Plan dir: .agents/plans
```

| Setting       | Meaning                                                                                                                                                            | Default                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Base branch   | The branch each wave starts from and is fast-forwarded into.                                                                                                       | the branch checked out in the main checkout                              |
| Max lanes     | How many delegates and reviewers run at once, counted together.                                                                                                    | 4                                                                        |
| Task check    | The fast check a delegate (and a reviewer, for a check it reruns) runs on one task: lint, types and tests for what changed.                                        | none; they run the task's checks and the tests the change affects        |
| Wave check    | The command that must pass on the integrated wave before the base branch moves: the full check and the full e2e suite. It runs once per wave, never per task.      | `Check command`; with neither, ask the owner at setup                    |
| Check command | The older name of `Wave check`, read and passed on in its place when that is missing.                                                                              | none                                                                     |
| App up        | Starts the worktree's app for trying a change or a browser check, waits until it answers, and prints its URL and any login.                                        | none; the worker starts the app itself                                   |
| App down      | Stops what `App up` started. A worker runs it before its final reply.                                                                                              | none; the worker stops what it started, by PID                           |
| Push          | What may be pushed. Task and batch branches are always pushable; the base is pushed only when the owner says (`never`, `after each wave`, `after each milestone`). | task and batch branches; base never                                      |
| Provision     | A shell command `logic-wt create` runs inside each new worktree (install dependencies, copy `.env`).                                                               | none                                                                     |
| Teardown      | A shell command `logic-wt remove` runs inside a worktree before removing it.                                                                                       | none                                                                     |
| Worktree root | Where worktrees go, relative to the main checkout or absolute.                                                                                                     | `../<repo>-worktrees`                                                    |
| Branch prefix | The prefix of each worktree's branch.                                                                                                                              | `wave/`                                                                  |
| Ledger        | Where the ledger lives: `github` (issues) or `file` (`.agents/ledger.md`, not committed).                                                                          | `github` when `gh` is signed in and the origin is on GitHub, else `file` |
| Ledger repo   | The `owner/repo` that holds the run and task issues: the repo whose code the run changes.                                                                          | the origin's repo                                                        |
| Project       | An optional Projects v2 board, `owner/number`, that mirrors each task's state. Labels stay the source of truth.                                                    | none                                                                     |
| Plan dir      | Where planners write plans. Keep it out of git.                                                                                                                    | `.agents/plans`                                                          |

Notes:

- Provision output must be ignored by git (for example `node_modules/`), or the new worktree counts as dirty and
  `logic-wt remove` refuses it.
- The coordinator reads max lanes, the wave check and Push. Delegates, reviewers and planners read the task
  check and the app commands from the copy in their worktree, and the delegate that integrates a wave reads the
  wave check there; when the file is not committed, the coordinator puts those lines in each dispatch, the wave
  check under whichever key the file has (`Wave check`, else `Check command`).
  `logic-wt` reads the worktree settings, and `scripts/ledger` reads the last four.
- A task's own checks stay narrow: the test files and specs it names. The whole test suite, the whole e2e suite
  and the production build belong to the wave check.
- Work that changes two repos is a run in the repo where most of it lands; a task for the other repo can be filed
  there by hand and added as a sub-issue (GitHub links sub-issues across repos of one owner).
- If the wave check is missing, the coordinator asks the owner once and records the answer in this file.
