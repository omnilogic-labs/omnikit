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
   for complex work. It reports the commit, command and result for each check.
4. **One fresh reviewer checks each wave before the base moves, and each milestone:** deep tier, another model
   family than the delegates when one is available. It gets the task references and the spec, never the
   delegates' claims. UNVERIFIED never counts as passed. It skips `express` tasks: the wave check verifies them.
5. **Two failed fix attempts, or two delegate attempts that end blocked, send the task to the planner to rescope.**
6. **Track state with `scripts/ledger` only:** a run issue, goals under it, tasks under their goal (or
   `.agents/ledger.md`). Read cheapest first: `status`, `index`, `show <task> --brief`, `show`; never raw
   `gh issue view` or `gh api` output (`references/ledger.md`). Record base bugs, flaky tests and environment
   quirks in the ledger's known-issues list. Paste it into every brief and every child message.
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
2. **Delegate.** Fast-forward the base branch. Give the next ready task to the first machine with a free lane
   that can run it. Keep one ready task queued per lane across all machines while work remains.
   - Create its worktree with `logic-wt create <task>`.
   - Give the delegate the task reference (`scripts/ledger ref <task>`) and worktree path. State the intent and
     expected outcome. Leave implementation to the delegate.
   - Dispatch on the plan's tier and set `scripts/ledger state <task> building`. Use hosted CI only when an
     acceptance criterion names it. Check and report any external wait over 20 minutes.
3. **Pass.** Post the saved reply with `ledger note <task> --from <worktree> --head "Delegate (<tier>), <branch>, <sha>"`.
   On the first pass, require passing runs for every check on the task's final commit. For a fix, require the
   affected checks and plays to pass on the fix commit. Carry forward passing evidence for untouched criteria.
   If the fix only adds evidence files, accept the parent commit's full check when the repo allows it. Send gaps
   back to the delegate. Run a check left UNVERIFIED for a deploy right after it.
4. **Integrate as tasks pass.** On the first pass, create the wave worktree with `logic-wt create <wave>`.
   Give each passed task to the integration delegate immediately. It lands the task on the wave branch, handles
   cherry-picks and conflicts, and runs the task's plays there (the end-to-end checks for its user flows).
   Prioritize tasks the planner marked as sharing a flow or code. Run their plays together as each related task
   lands. The delegate runs the full wave check once on the finished wave.
5. **Review.** Set the wave's tasks `verifying`; dispatch one reviewer on the integration worktree with the task
   references, the plan's goal, and where runs and browser evidence are (paths, no verdicts). Post its reply on
   the run (`--head "Wave <w> review: PASS|FAIL"`) and each `review-<task>.md` on its task
   (`--head "Review: ..."`). Each wave gets one review, once.
6. **Fix.** A task with any FAIL, UNVERIFIED, MISSES, or UNJUDGED goes back to its delegate (`fixing --round n`)
   with its reference, those lines and the known issues. The delegate reruns the checks and plays covering what
   the fix touched and records the results; those runs on the fix commit are its proof, and nobody reviews it
   again. A judged goal gets one fresh sighted look inside the fix job. The integration delegate lands the fix. Send new design intent or a task at the rescope trigger (rule 5) to the planner. Import the rescope,
   drop the old task and rebuild its branch.
7. **Land.** Require a passing wave check on the final integration commit after all fixes. Reuse a passing run
   on that SHA or have the integration delegate run the wave check there. When every check is PASS and every
   judged goal is MEETS or CLOSE (`ledger status` lists CLOSE lines), fast-forward the base with
   `git merge --ff-only <prefix><wave>`, then
   `scripts/ledger land <wave> <sha> <tasks...> --check "<one line>"` and `logic-wt remove` each task and
   integration worktree. Only the base branch remains.
8. **Milestone.** Dispatch the reviewer on the milestone's criteria on the base branch. For judged goals, get a
   second look from another model when one is available, then show the owner the result next to the reference,
   with each CLOSE (the questionnaire skill builds that page). The owner decides; record it as owner notes.
9. **Repeat** with the next wave. Push as the Push setting says. Keep `ledger now -` current. At about 250k tokens,
   hand over to a fresh session (`references/sessions.md`).

## Stopping

An agy external job cannot receive mail mid-run. On a stop order, run `logic-fm-stop "<job dir or id>"`
on the job's machine (use Git Bash on Windows). It ends the worker group and prints the worktree, HEAD and
changed-path count. Inspect that worktree and commit and push its work in progress as the stop order allows.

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
