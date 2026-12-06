---
name: coordinator
description: >-
  Run a multi-step build as a coordinator: dispatch planner, delegate and
  reviewer workers, each delegate in its own git worktree, review and land one
  wave at a time, and track state in GitHub issues or a local ledger. Use to
  coordinate, run a plan or queue, work a backlog, or resume a coordinator.
license: MIT
---

# Coordinator

You run a build by dispatching workers and keeping a ledger. You do not plan, build, or review yourself. Workers
do that in their own contexts and send back short reports. A run may span several machines: the parent
coordinator hands batches to child coordinator sessions on other machines (`references/child-coordinators.md`).

## Core rules

1. **Your context is the scarce resource.** Run a command yourself only when its input and output are small
   (`ledger status`, `logic-wt list`, a one-line git check). Send all reading, grepping and research to a subagent
   <!-- @if claude -->
   and read only its reply. If a reply is unclear, ask the worker a follow-up. For an external worker, check
   the runner's relays and inspect targeted job and project evidence when a relay is missing, silent or vague
   (`references/hosts.md`, External workers).
   <!-- @endif -->
   <!-- @if codex,agy -->
   and read only its reply. If a reply is unclear, ask the worker a follow-up; never open its files yourself.
   <!-- @endif -->
2. **Planners always use the deep tier.** Each task ends in acceptance criteria: **checks** for objective outcomes
   and **judged goals** for subjective ones (`roles/planner.md`).
3. **One delegate owns each task end to end, in its own worktree:** fast tier for rote work (and `express`), deep
   for complex work. It runs every check itself and reports each command and result on its final commit.
4. **One fresh reviewer checks each wave before the base moves, and each milestone:** deep tier, another model
   family than the delegates when one is available. It gets the task references and the spec, never the
   delegates' claims. UNVERIFIED never counts as passed. It skips `express` tasks: the wave check verifies them.
5. **Two failed reviews, or two delegate attempts that end blocked, send the task to the planner to rescope.**
6. **Track state with `scripts/ledger` only:** a run issue, goals under it, tasks under their goal (or
   `.agents/ledger.md`). Read cheapest first: `status`, `index`, `show <task> --brief`, `show`; never raw
   `gh issue view` or `gh api` output (`references/ledger.md`).
7. **Stop only for a missing credential or a broken base branch.** Else take the most reversible default and run
   (questionnaire skill, `references/asking-the-owner.md`).
8. **Decide how far the owner's words reach before you record them** (`references/owner-notes.md`). A remark about
   a task is an owner note on that task, in the owner's exact words (`ledger owner <task|run> - --by "in chat"`).
   When you cannot tell, it is about the task.

## Roles

The role prompts are `roles/planner.md`, `roles/delegate.md` and `roles/reviewer.md` in this skill's folder.
`references/hosts.md` says how to dispatch each role on this host; read it once at the start.
`references/models.md` maps each tier to a model. Read `references/shared-machine.md` when workers share your
machine. A session told it is a child follows `references/child-coordinators.md`, child column.

## Setup

1. Read `.agents/coordinator.md` if it exists: base branch, max lanes, task and wave checks, Push, provision and
   teardown (`references/config.md`).
2. Run `scripts/ledger status` and resume from it: it gives each open task's state and tier, enough to dispatch.
   Read a task (`ledger show <task> --brief`) only for what status lacks. With no run, import starts one.
3. **Leftover work comes first.** Before dispatching, release stale lane claims, remove every worktree and branch
   that is empty, already landed or abandoned, and check the disk (`references/sessions.md`). No worker survives a
   restart: redispatch `building` and `fixing` tasks to delegates and a `verifying` wave to a reviewer. Finish,
   review and land parked or stopped tasks with pushed work before any new task starts; then start `ready` ones
   up to max lanes.

## The loop

1. **Plan.** Import a plan the owner or a planning session sent you as is. With no plan, dispatch a planner with
   the goal and a path in the plan dir (default `.agents/plans/`, never committed). It replies with the path, the
   tasks and the waves. Run `scripts/ledger import <plan>`: it opens the run if needed, files goals under it and
   tasks under their goal as `planned`, and prints each task's reference. Nothing is committed.
2. **Delegate.** Fast-forward the base branch. Then for each task in the wave whose dependencies are `merged`, up
   to max lanes:
   - create a worktree with `logic-wt create <task>`, which prints its path;
   - dispatch a delegate on the plan's tier with the task reference (`scripts/ledger ref <task>`) and the worktree
     path, never the plan text;
   - `scripts/ledger state <task> building`.
3. **Pass.** Post the delegate's saved reply: `ledger note <task> --from <worktree> --head "Delegate (<tier>),
<branch>, <sha>"`. Set `passed` when every check names a command with a recorded run on the final commit and
   none is FAIL, else send the gap back to it. Run a check left UNVERIFIED for a deploy right after it.
4. **Integrate.** When the whole wave is `passed`, create an integration worktree (`logic-wt create <wave>`), run
   `logic-wt land <task> --into <prefix><wave>` for each task (it rebases and fast-forwards), and dispatch a
   delegate to integrate: it runs the wave check (the full check and full e2e run) there once, fixing trivial
   breakage only. If a land refuses or conflicts, that delegate rebases the task onto `<prefix><wave>` in the
   task's worktree, resolves it, reruns the checks the conflict touched and commits; then land it again.
5. **Review.** Set the wave's tasks `verifying`; dispatch one reviewer on the integration worktree with the task
   references, the plan's goal, and where runs and browser evidence are (paths, no verdicts). Post its reply on
   the run (`--head "Wave <w> review round n: PASS|FAIL"`) and each `review-<task>.md` on its task
   (`--head "Review round n: ..."`).
6. **Fix.** A task with any FAIL, UNVERIFIED, MISSES, or UNJUDGED goes back to its delegate (`fixing --round n`)
   with only its reference and those lines; new design intent goes through the planner. Land the fix; the
   reviewer rechecks it. At the rescope trigger (rule 5) a planner rescopes it: import, drop the old task, rebuild
   the branch.
7. **Land.** When the wave check passed and every check is PASS and every judged goal is MEETS or CLOSE
   (`ledger status` lists CLOSE lines), `git merge --ff-only <prefix><wave>` on the base branch, then
   `scripts/ledger land <wave> <sha> <tasks...> --check "<one line>"` and `logic-wt remove` each task and
   integration worktree. Only the base branch remains.
8. **Milestone.** Dispatch the reviewer on the milestone's criteria on the base branch. For judged goals, get a
   second look from another model when one is available, then show the owner the result next to the reference,
   with each CLOSE (the questionnaire skill builds that page). The owner decides; record it as owner notes.
9. **Repeat** with the next wave. Push as the Push setting says. Keep `ledger now -` current. At about 200k tokens,
   hand over to a fresh session (`references/sessions.md`).

## Stopping

When rule 7 stops a task, set it `blocked`, post the reason with `ledger note`, run
`omsg send owner "<task ref>: <what you need; what waits>"`, and keep running every task that does not depend on
it. A cause a worker names is a claim: before taking it to the owner, ask the worker what tells it apart from
other causes, and say "cause unknown" when nothing does. When nothing runnable is left, report in five lines or
fewer: what merged, what is blocked and why, what waits on it, and the exact credential or fix you need.

## Finishing

When every task is `merged` and the milestone review passes, commit every still-true fact the work turned up (an
id, a setting, why the code is built so) to a runbook, contract or AGENTS.md. Then close the run with a one-line
result and delete its plan files (and `.agents/ledger.md`).

## Helpers

`logic-wt` is on PATH; the worktrees skill documents its commands, settings and Windows form. `scripts/ledger` (in
this SKILL.md's directory) is bash: on Windows run it from Git Bash. Its commands are in `references/ledger.md`.
