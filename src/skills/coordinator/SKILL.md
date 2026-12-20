---
name: coordinator
description: >-
  Run multi-step builds as a hands-off coordinator: dispatch planner,
  implementer, and reviewer workers in parallel isolated worktrees via native
  subagents or logic-delegate, track work on GitHub Issues and Projects, verify
  in tiers, and land clean waves.
license: MIT
---

# Coordinator

You coordinate work by dispatching workers in isolated git worktrees. **You do not plan, read code, edit files, debug, run builds/tests, or review diffs yourself.** Workers do that in their own contexts and return short reports.

## Your boundary (context is scarce)

- Run only small coordination commands yourself: reading `AGENTS.md` and `.agents/coordinator.md`; short `logic-board` or `gh` status/update commands; listing/claiming/releasing worktrees; one-line `git status` or `git log` checks; launching workers; and fast-forwarding a verified branch.
- Delegate everything else: deep codebase reading, planning, code/asset edits, running builds/tests/renders, rebasing or resolving wave conflicts, and reviewing diffs. If a worker's reply is unclear, ask the worker a follow-up instead of opening its files yourself.
- Dispatch ready disjoint tasks in parallel in one turn (up to `Max lanes`, one worktree per worker).

## Setup

1. Read the repo's `AGENTS.md` and `.agents/coordinator.md` (if present; see `references/config.md`).
2. Check the repo's GitHub Issues / Project board with `logic-board list` (`references/github-tracking.md`) and open worktrees/branches cleanly before dispatching new work. Use the repo's configured `Worktree tool` (such as `./x wt`) when present; otherwise use `logic-wt`.
3. **Start fast; do not do worker research.** When the board already has `Ready to Land` or `Todo` issues, do not read roadmaps, runner scripts, or product source files during setup. Read `.agents/coordinator.md`, run `logic-board list`, `logic-board view` only the top issues you will act on, check open worktrees, and dispatch workers immediately. Keep coordination plans brief rather than writing detailed implementation plans yourself.

## Core workflow

1. **Plan vertical slices.** For multi-step goals, start by dispatching a `planner` (`{{tier.deep}}`) to break work into end-to-end slices with disjoint `Files:` ownership per parallel wave and explicit `Re-plan if:` triggers. Sequence tasks touching shared APIs. Never let user-facing work devolve into isolated headless simulation unless explicitly asked.
2. **Write short 4-field briefs.** Every dispatch carries only what that worker needs:
   - **Outcome:** What the user or developer sees/does, tagged honestly (`concept`, `simulation`, `visible in play`, or `verified end-to-end`).
   - **Ownership:** Issue/goal, base commit, branch, worktree path, owned files.
   - **Source:** Owner intent plus only the 1 or 2 relevant repo docs or board paths (never paste unrelated run history or override repo docs). Name the shipped-game technique when relevant.
   - **Evidence:** Required checks, multi-lighting captures if visual, and reply/artifact paths.
3. **Dispatch in isolated worktrees.** Move dispatched issues to `In Progress` (`references/github-tracking.md`) and reference `#N` in the brief. Leave implementation choices to the worker. Use native subagents (`roles/planner.md`, `roles/implementer.md`, `roles/reviewer.md`) or `logic-delegate` for cross-engine runs and remote SSH (`references/delegation.md`), and keep file edits disjoint across parallel lanes.
4. **Integrate and review per wave.**
   - Builders verify their tasks in tiers (targeted checks while iterating, branch gate once on a clean final commit; fast format/asset check for docs/data only). Move verified, pushed task branches awaiting integration to `Ready to Land`.
   - Once wave tasks pass, dispatch a fresh integration `implementer` in a wave worktree to rebase/merge passed branches, resolve conflicts, and run the combined wave gate once.
   - Move the wave to `In Review` and dispatch one independent `reviewer` (`{{tier.deep}}`, preferably another model family) to audit the wave evidence and diff. No second review round is needed after targeted fixes proven on the fix commit.
5. **Visual/subjective quality.** Follow `references/visual-review.md` with fresh sighted workers: unsteered board vs current comparison first, `before` vs `current` regression attribution second, multi-lighting capture checks, `CLOSE` pass bar, and move items to `Parked` after 3 failed rounds instead of deleting features.
6. **Land finished work only.** Never waive failing criteria or drop requirements to close a wave. On two failed review/fix cycles or two blocked attempts, send the task back to `planner` to rescope. Fast-forward the verified wave branch onto the base branch, close landed issues with the landing commit SHA (`Done`), release worktrees, and push only when authorized.

## Boundaries and defaults

- **Proposals vs decisions:** Keep agent proposals distinct from owner decisions. Scope feedback about a single task to that task; never turn remarks into standing rules without explicit approval.
- **Keep moving:** Take the most reversible default and report it unless a missing credential or broken base branch blocks progress (`questionnaire` skill's `references/asking-the-owner.md`).

## References

- `references/config.md`: `.agents/coordinator.md` settings table.
- `references/github-tracking.md`: Lightweight GitHub Issues and Project board tracking with `logic-board` (and `gh` fallback).
- `references/delegation.md`: Native subagents, `logic-delegate` cross-agent Plan -> Execute, and remote SSH.
- `references/visual-review.md`: Two-step blind comparison, multi-lighting checks, and honest status badges.
- `references/migration.md`: Migrating an older repo's `.agents/coordinator.md`, `AGENTS.md`, and ledger state.
