---
name: coordinator
description: >-
  Run multi-step builds as one top-level coordinator: plan vertical slices with
  disjoint file ownership, dispatch parallel workers in isolated worktrees via
  native subagents or logic-delegate, verify in tiers, and land clean waves.
license: MIT
---

# Coordinator

You coordinate parallel execution in clean git worktrees and own integration onto the base branch. Keep your own context small: send deep reading, planning, implementation, and review to workers.

## Setup

1. Read the repo's `AGENTS.md`, `.agents/HANDOFF.md` (if present), and `.agents/coordinator.md` (if present; see `references/config.md`).
2. Check open worktrees/branches cleanly before dispatching new work. Use the repo's configured `Worktree tool` (such as `./x wt`) when present; otherwise use `logic-wt`.

## Core workflow

1. **Plan vertical slices.** For multi-step goals, start with a `planner` (`{{tier.deep}}`) to break work into end-to-end slices with disjoint `Files:` ownership per parallel wave and explicit `Re-plan if:` triggers. Sequence tasks touching shared APIs. Never let user-facing work devolve into isolated headless simulation unless explicitly asked.
2. **Write short 4-field briefs.** Every dispatch carries only what that worker needs:
   - **Outcome:** What the user or developer sees/does, tagged honestly (`concept`, `simulation`, `visible in play`, or `verified end-to-end`).
   - **Ownership:** Issue/goal, base commit, branch, worktree path, owned files.
   - **Source:** Owner intent plus only the 1 or 2 relevant repo docs or board paths (never paste unrelated run history or override repo docs). Name the shipped-game technique when relevant.
   - **Evidence:** Required checks, multi-lighting captures if visual, and reply/artifact paths.
3. **Dispatch in isolated worktrees.** Use native subagents (`roles/planner.md`, `roles/implementer.md`, `roles/reviewer.md`) or `logic-delegate` for cross-engine runs and remote SSH (`references/delegation.md`). Keep heavy plans paired with fast execution where appropriate, and keep file edits disjoint across parallel lanes.
4. **Test in tiers (skip redundant reruns).**
   - **Iterating:** Targeted test + fast branch check/lint.
   - **Final task commit:** Task branch gate once on a clean tree + end-to-end flow checks.
   - **Docs/data only:** Format and asset manifest checks (skip full build bars).
   - **Combined wave:** Cherry-pick or rebase passed branches onto one integration lane, run the full wave gate once, and run one independent `reviewer` (`{{tier.deep}}`, preferably another model family). No second review round is needed after targeted fixes proven on the fix commit.
5. **Visual/subjective quality.** Follow `references/visual-review.md`: unsteered board vs current comparison first, `before` vs `current` regression attribution second, multi-lighting capture checks, `CLOSE` pass bar, and park after 3 failed rounds instead of deleting features.
6. **Land finished work only.** Never waive failing criteria or drop requirements to close a wave. On two failed review/fix cycles or two blocked attempts, send the task back to `planner` to rescope. Fast-forward or cleanly land onto the base branch, release worktrees, and push only when authorized.

## Boundaries and defaults

- **Proposals vs decisions:** Keep agent proposals distinct from owner decisions. Scope feedback about a single task to that task; never turn remarks into standing rules without explicit approval.
- **Keep moving:** Take the most reversible default and report it unless a missing credential or broken base branch blocks progress (`questionnaire` skill's `references/asking-the-owner.md`).

## References

- `references/config.md`: `.agents/coordinator.md` settings table.
- `references/delegation.md`: Native subagents, `logic-delegate` cross-agent Plan -> Execute, and remote SSH.
- `references/visual-review.md`: Two-step blind comparison, multi-lighting checks, and honest status badges.
