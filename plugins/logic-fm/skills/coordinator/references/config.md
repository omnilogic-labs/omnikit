# Repo settings: `.agents/coordinator.md`

A repo can keep its coordinator settings in `.agents/coordinator.md`, at the root of the main checkout. Each setting
is one `key: value` line, optionally as a list item or with the key in bold. Keys are not case sensitive. Anything
else in the file (headings, notes) is ignored by `logic-wt` but still read by the coordinator.

```markdown
- Base branch: main
- Task check: `bun run check:changed`
- Wave check: `bun run check && bun run test:e2e`
- Push: task and batch branches always; base when the owner says
- Models: Codex deep `<model>` at effort `<effort>`; Claude Code fast `<model>`
```

| Setting        | Meaning                                                                                                                                                                                                                                                                       | Default                                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Base branch    | The branch each wave starts from and is fast-forwarded into.                                                                                                                                                                                                                  | the branch checked out in the main checkout                                                                                        |
| Models         | The repo's own tier-to-model choices per host (model, and effort where the host has one), overriding `references/models.md` (owner note: docs/owner-notes.md#2026-12-08-model-lineup).                                                                                        | the kit's table in `references/models.md`                                                                                          |
| Max lanes      | How many delegates and reviewers run at once, counted together.                                                                                                                                                                                                               | 4                                                                                                                                  |
| Task check     | The fast check a delegate (and a reviewer, for a check it reruns) runs on one task: lint, types and tests for what changed.                                                                                                                                                   | none; they run the task's checks and the tests the change affects                                                                  |
| Wave check     | The command that must pass on the integrated wave before the base branch moves: the full check and the full e2e suite. It runs once per wave, never per task.                                                                                                                 | none; the coordinator uses the repo's full test and e2e commands as a reversible default (SKILL.md rule 7) and notes it on the run |
| App up         | Starts the worktree's app for trying a change or a browser check, waits until it answers, and prints its URL and any login.                                                                                                                                                   | none; the worker starts the app itself                                                                                             |
| App down       | Stops what `App up` started. A worker runs it before its final reply.                                                                                                                                                                                                         | none; the worker stops what it started, by PID                                                                                     |
| Push           | What may be pushed. Task and batch branches are always pushable; the base is pushed only when the owner says (`never`, `after each wave`, `after each milestone`).                                                                                                            | task and batch branches; base never                                                                                                |
| Provision      | A shell command `logic-wt create` runs inside each new worktree (install dependencies, copy `.env`).                                                                                                                                                                          | none                                                                                                                               |
| Teardown       | A shell command `logic-wt remove` runs inside a worktree before removing it.                                                                                                                                                                                                  | none                                                                                                                               |
| Worktree root  | Where worktrees go, relative to the main checkout or absolute.                                                                                                                                                                                                                | `../<repo>-worktrees`                                                                                                              |
| Branch prefix  | The prefix of each worktree's branch.                                                                                                                                                                                                                                         | `wave/`                                                                                                                            |
| Ledger         | Where the ledger lives: `github` (issues) or `file` (`.agents/ledger.md`, not committed).                                                                                                                                                                                     | `github` when `gh` is signed in and the origin is on GitHub, else `file`                                                           |
| Ledger repo    | The `owner/repo` that holds the run and task issues: the repo whose code the run changes.                                                                                                                                                                                     | the origin's repo                                                                                                                  |
| Project        | An optional Projects v2 board, `owner/number`, that mirrors each task's state. Labels stay the source of truth.                                                                                                                                                               | none                                                                                                                               |
| Plan dir       | Where planners write plans. Keep it out of git.                                                                                                                                                                                                                               | `.agents/plans`                                                                                                                    |
| Evidence       | A command `ledger close` runs in the task's worktree to find a passing run; its last line is posted with the reply. `{task}`, `{branch}` and `{sha}` are filled in.                                                                                                           | none                                                                                                                               |
| Release        | A command `ledger close` runs in the main checkout to free the task's lane, with the same fill-ins.                                                                                                                                                                           | none; the lane is kept                                                                                                             |
| Evidence reuse | Globs, separated by commas, for files a commit may change and still reuse an ancestor's evidence (`checks/**, shots/**`). `ledger close` then looks for evidence on the nearest ancestor whose later changes all match (`ledger.md`, Closing a task). A `*` also matches `/`. | none; only the final commit's evidence counts                                                                                      |

A `## Brief` heading holds text `ledger brief` adds to every delegate brief, as written, up to the next heading:
the project's own pointers, such as where its look protocol or archive lives. `## Integrate brief` does the same
for `--role integrate` briefs (without one they get `## Brief`). Keep it to pointers into the repository's docs;
a rule written only here is one the worker reads nowhere else.

```markdown
## Brief

Visual changes follow AGENTS.md, Looking at the game. Old run records are in docs/archive/.
```

Notes:

- Provision output must be ignored by git (for example `node_modules/`), or the new worktree counts as dirty and
  `logic-wt remove` refuses it.
- The coordinator reads max lanes, Models, the wave check and Push; workers read the rest from their worktree's copy
  (`hosts.md`, Browser checks, for an uncommitted file). `logic-wt` reads the worktree settings, and
  `scripts/ledger` reads the last seven, the worktree settings, `Task check`, `App up`, `App down`, `Wave check` and
  the Brief headings.
- Work that changes two repos is a run in the repo where most of it lands; a task for the other repo can be filed
  there by hand and added as a sub-issue (GitHub links sub-issues across repos of one owner).
