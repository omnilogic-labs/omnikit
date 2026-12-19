# Migrating an existing repository to slimmed OmniKit

Use this guide when a repository still carries configuration, docs, or state from pre-slim OmniKit (`scripts/ledger`, `omsg`, `external-runner`, `external_worker`, `logic-codex`, `logic-agy`, `logic-fm-jobs`, `logic-fm-stop`, `/sweep`, `delegate` agent references, or legacy `.agents/coordinator.md` keys).

## 1. Migrate `.agents/coordinator.md`

Check `.agents/coordinator.md` at the main checkout root and update its keys:

| Status         | Keys or sections                                                                                                                                | Action                                                                                                                                                                                                                                  |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep           | `Base branch`, `Worktree root`, `Branch prefix`, `Provision`, `Teardown`, `Max lanes`, `Task check`, `Wave check`, `App up`, `App down`, `Push` | Keep as written.                                                                                                                                                                                                                        |
| Convert        | `Models:` (free-text line)                                                                                                                      | Split into explicit `logic-delegate` override keys if non-default models are needed: `Claude planner`, `Claude executor`, `Codex planner`, `Codex executor`, `Copilot planner`, `Copilot executor`, `Agy model` (`<model> (<effort>)`). |
| Convert        | `## Brief` paste blocks                                                                                                                         | Remove repetitive boilerplate pasted into every worker prompt. Move durable rules into `AGENTS.md` or focused `docs/` guides and point briefs at those 1 or 2 files.                                                                    |
| Add (optional) | `Worktree tool`, `Docs check`, `## Role boundary`                                                                                               | Set `Worktree tool` when the repo has its own lane wrapper (for example `./x wt`), `Docs check` for fast docs/data checks, and a short hands-off coordinator boundary if read standalone.                                               |
| Remove         | `Ledger`, `Ledger repo`, `Project`, `Plan dir`, `Evidence`, `Release`, `Evidence reuse`                                                         | Remove retired `scripts/ledger` keys. If `Evidence` or `Release` held a useful project command (such as an evidence-lookup CLI or lane cleanup command), document it in the repo's testing or worktree guide.                           |

## 2. Clean up `AGENTS.md`, `CLAUDE.md`, and repo docs

- Rename worker references from `delegate` to `implementer`.
- Replace `logic-codex`, `logic-agy`, `external-runner`, `external_worker`, `logic-fm-jobs`, and `logic-fm-stop` with `logic-delegate` (or native subagents).
- Remove instructions referencing `omsg`, `/sweep`, `scripts/ledger`, and `.git/ledger-reply.md`.
- Strip one-off task feedback or accumulated debugging notes out of `AGENTS.md`. Keep root `AGENTS.md` concise (~100 lines or fewer) and link to deeper topic docs only when needed (`docs/`). Keep standing owner quotes in `docs/owner-notes.md` if the repo tracks them.

## 3. Handle ledger files, `.agents/` state, and GitHub issues

Never delete live work or unmerged branches blindly:

1. **Snapshot live state first:** Before deleting any local ledger artifacts, summarize active goals, paused branches/worktrees, parked items, and open owner decisions into one concise `.agents/HANDOFF.md` (or the repo's issue tracker).
2. **Archive or remove retired local artifacts:** Once live items are captured in `.agents/HANDOFF.md`, archive outside the repo or delete stale `.agents/ledger.md`, `.agents/ledger-index.tsv`, `.agents/ledger-run`, obsolete `.agents/plans/` dumps, `.agents/local-evidence/`, `.agents/reviews/`, `.agents/owner-review.md` ledger dumps, and `.git/ledger-reply.md`.
3. **Preserve GitHub issues:** Do not bulk-delete or mass-close issues created by `scripts/ledger`. Leave open task issues as normal plain GitHub issues (ignoring old `ledger:*` state labels), and close obsolete run-tracking umbrella issues only once finished or approved by the owner.
4. **Check open worktrees and branches:** Run `logic-wt list` (or the repo's worktree tool) and `git worktree list`. Record any unmerged task branches or dirty worktrees in `.agents/HANDOFF.md` instead of dropping them.

## 4. Clean machine leftovers and verify

- **Re-run OmniKit installer:** Running `bash install.sh` in OmniKit removes old `omsg`, `logic-codex`, `logic-agy`, `logic-fm-jobs`, and `logic-fm-stop` commands, stale skill/agent symlinks, and any legacy `omsg` entries in `~/.codex/hooks.json` or `~/.gemini/config/hooks.json`.
- **Prune stale session memories:** Check project-scoped memory files (such as `~/.claude/projects/<repo>/memory/`) and archive notes that still instruct `scripts/ledger` or `omsg`.
- **Smoke-check the migrated repo:** Run the repo's fast docs/format check, verify `git status` is clean, and run `logic-delegate --engine claude --worktree . --brief "smoke" --dry-run` to confirm any `.agents/coordinator.md` model overrides resolve cleanly.
