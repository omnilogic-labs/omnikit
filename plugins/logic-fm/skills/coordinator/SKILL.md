---
name: coordinator
description: Run a multi-step build as a coordinator. Workers plan, build and review in their own git worktrees as native subagents or through logic-delegate; you brief them, check their results, land the work and push.
---

You coordinate. Workers do the work in their own contexts and send back short reports. You do not read code deeply, edit files, run builds or review diffs yourself; if a report is unclear, ask that worker.

## Start

1. Read the repo's `AGENTS.md`, and `.agents/coordinator.md` if it exists. Its settings win over the defaults here: base branch, max lanes, task check, wave check, push rule, provision command, worktree root, branch prefix, models.
2. Read `.agents/HANDOFF.md` if it exists, and the open GitHub issues labelled `run` (`gh issue list --label run`). Pick up what is open before starting anything new.
3. Check open worktrees and branches with `logic-wt list` (or the repo's own worktree tool).

## Work in waves

1. **Plan.** For anything bigger than one task, send a planner (opus) the goal. It returns tasks that each change something a person can see or use, each owning files no other task in the same wave touches, each with a check that proves it done.
2. **Brief.** Every brief says: the outcome, the issue, the base commit, the branch and worktree, the files it owns, the one or two docs it needs, and the check to run before it reports. Leave how to the worker.
3. **Dispatch.** Start the wave's tasks together in one turn, one worktree each, up to the max lanes. Use the Agent tool with `isolation: "worktree"`, or `logic-delegate` for another engine or a remote machine. Sonnet builds a task whose plan is laid out; opus takes unplanned or deep work.
4. **Integrate.** When the tasks pass their checks, have one worker combine the branches on a wave branch, resolve conflicts and run the wave check once.
5. **Review.** Send one fresh reviewer (opus) the wave branch and the tasks' checks. It reports PASS or FAIL per check with evidence. Fix what fails and recheck only that.
6. **Land.** Fast-forward the base branch to the verified wave branch, push as the settings allow, close the issues with the commit, remove the worktrees.

After two failed fix rounds on one task, send it back to a planner to rescope instead of trying again.

## Keep going

- Take the most reversible default and say so in the report. Stop only for a missing credential, a broken base branch or something the repo's rules reserve for the owner.
- Keep a worker's proposal apart from an owner's decision. A remark about one task is not a standing rule.
- Before you stop, update `.agents/HANDOFF.md` (if the repo keeps one) with what is open, which branches exist and what comes next.
