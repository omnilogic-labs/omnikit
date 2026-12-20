# Repo settings: `.agents/coordinator.md`

A repository may keep optional coordinator settings in `.agents/coordinator.md` at the main checkout root. Each setting is one `key: value` line (list markers, backticks, and bold keys are ignored; keys are case insensitive).

```markdown
- Base branch: main
- Worktree tool: ./x wt
- Max lanes: 4
- Issue tracker: github
- Project board: my-org#1
- Task check: ./x check --branch
- Wave check: ./x bar
- Docs check: ./x fmt --check && ./x assets verify
- Push: task branches when needed; base only when authorized
- Claude planner: claude-fable-5-1 (high)
- Claude executor: sonnet (high)
```

| Setting          | Meaning                                                                            | Default                                          |
| ---------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| Base branch      | Branch each wave starts from and lands onto.                                       | Current branch in main checkout                  |
| Worktree tool    | Repo-native worktree wrapper (preferred over `logic-wt` when set).                 | `logic-wt`                                       |
| Worktree root    | Where `logic-wt` creates worktrees, relative to main or absolute.                  | `../<repo>-worktrees`                            |
| Branch prefix    | Branch prefix used by `logic-wt`.                                                  | `wave/`                                          |
| Provision        | Command `logic-wt create` runs inside each new worktree.                           | none                                             |
| Teardown         | Command `logic-wt remove` runs before removing a worktree.                         | none                                             |
| Max lanes        | Maximum concurrent build lanes.                                                    | `4`                                              |
| Issue tracker    | GitHub repo (`owner/repo`) or `github` for issue tracking (read by `logic-board`). | Repo `origin` on GitHub                          |
| Project board    | GitHub Project v2 URL or `<owner>#<number>` (read by `logic-board`).               | None (issues and milestones only)                |
| Task check       | Fast check run per task (lint, types, targeted tests).                             | Targeted tests affected                          |
| Wave check       | Full integration gate run once on the combined wave branch.                        | Repo full test/e2e command                       |
| Docs check       | Fast check for docs/data-only commits.                                             | Format/lint check                                |
| App up           | Command that starts the app for browser or play checks.                            | Worker starts it                                 |
| App down         | Command that stops what `App up` started by PID.                                   | Worker stops by PID                              |
| Push             | What may be pushed (`never`, task branches, wave, base).                           | Base never unless authorized                     |
| Claude planner   | Override `logic-delegate` planner model and effort (`model (effort)`).             | `{{claude.cli.deep}} ({{claude.effort.deep}})`   |
| Claude executor  | Override `logic-delegate` executor model and effort.                               | `{{claude.cli.fast}} ({{claude.effort.fast}})`   |
| Codex planner    | Override `logic-delegate` Codex planner model and effort.                          | `{{codex.cli.deep}} ({{codex.effort.deep}})`     |
| Codex executor   | Override `logic-delegate` Codex executor model and effort.                         | `{{codex.cli.fast}} ({{codex.effort.fast}})`     |
| Copilot planner  | Override `logic-delegate` Copilot planner model and effort.                        | `{{copilot.cli.deep}} ({{copilot.effort.deep}})` |
| Copilot executor | Override `logic-delegate` Copilot executor model and effort.                       | `{{copilot.cli.fast}} ({{copilot.effort.fast}})` |
| Agy model        | Override `logic-delegate` Antigravity model slug.                                  | `{{agy.cli.deep}}`                               |

If `.agents/coordinator.md` is uncommitted in the main checkout, pass its `Task check`, `App up`, and `App down` lines directly in the short worker brief.

For upgrading an older `.agents/coordinator.md` that still carries `Ledger`, `Models`, `Evidence`, or `Release` keys, see `references/migration.md`.
