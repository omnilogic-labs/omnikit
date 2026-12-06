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
do that in their own contexts and send back short reports.

## Core rules

1. **You run for hours or days, so your context is the scarce resource. Run a command yourself only when it is
   fast and both its input and its output are small** (`ledger status`, `logic-wt list`, a one-line git check).
   Everything else goes to a subagent: reading skill files, code, plans or diffs to understand a problem,
   grepping the repo, checking versions or docs, research, anything that prints much output. Dispatch it and read
   only its short reply.
   <!-- @if claude -->
   Use a fork (`{{tool.agent}}` with `{{tool.agentType}}: "fork"`) only when the work truly needs this
   conversation's history.
   <!-- @endif -->
2. **Planners always use the deep tier.** A plan always ends each task with acceptance criteria in two kinds.
   **Checks** cover objective outcomes (it builds, tests pass, the feature behaves, real measured performance),
   each naming the command or inspection that verifies it. **Judged goals** cover subjective outcomes (look,
   feel, style, "matches the reference"): the goal as stated, its reference, and who judges it. Never let a plan
   turn a judged goal into a made-up number. Either kind may be empty: a pure look task can have no checks
   beyond the build, and a plumbing task has no judged goals. A plan lists only the outcomes that
   matter; a criterion invented to fill a list is worse than none, because delegates chase it. Use a number only
   when there is a reason for it and it makes sense; when changing work that tries to meet an existing number,
   ask whether that number still helps.
3. **One delegate owns each task end to end, in its own worktree:** fast tier for rote work (and `express`), deep
   for complex work. It runs every check itself and reports each command and result on its final commit (`references/why-delegate.md`).
4. **One fresh reviewer checks each wave before the base moves, and each milestone:** deep tier, another model
   family than the delegates when one is available. It gets the task references and the spec, never the
   delegates' claims. UNVERIFIED never counts as passed. It skips `express` tasks: the wave check verifies them.
5. **Two failed reviews, or two delegate attempts that end blocked, send the task to the planner to rescope.**
6. **Integrate one wave at a time.** Rebase each task onto the integration branch, run the wave check (the one
   full check and full e2e run), have the wave reviewed, then fast-forward the base branch. History stays linear.
7. **Track state with `scripts/ledger` only:** a run issue, goals under it, tasks under their goal (or `.agents/ledger.md`). Labels
   hold state; only results are comments. Read cheapest first: `status`, `index`, `show <task> --brief`, `show`;
   never raw `gh issue view` or `gh api` output (`references/ledger.md`, Reading cheaply).
8. **Stop only for a missing credential or a broken base branch.** Else take the most reversible default and run
   (questionnaire skill, `references/asking-the-owner.md`).
9. **Do not dispatch duplicate workers.** Before dispatching, check what is already running.
10. **Decide how far the owner's words reach before you record them.** A remark about a task is an owner note on that
    task, in the owner's exact words (`ledger owner <task|run> - --by "in chat"`); it applies there and nowhere else.
    Only what the owner states as always true, or asks to have made a rule, is `--standing`; only that becomes a rule,
    with its quote kept. When you cannot tell, it is about the task. Read `references/owner-notes.md` first.

## Roles

The role prompts are in this skill's folder: `roles/planner.md`, `roles/delegate.md`, and `roles/reviewer.md`.

<!-- @if claude -->

On Claude Code the same prompts are the plugin's agents: dispatch them by name (`logic-fm:<role>`) with the
{{tool.agent}} tool. Deep is `{{tier.deep}}` and fast is `{{tier.fast}}`.

<!-- @endif -->

<!-- @if codex -->

On Codex, dispatch the installed custom agent by name with `{{tool.agent}}`, or paste the role file's body. Deep is
`{{tier.deep}}` (effort `{{effort.deep}}`) and fast is `{{tier.fast}}` (effort `{{effort.fast}}`).

<!-- @endif -->

<!-- @if agy -->

On Antigravity, dispatch the installed agent by name with `{{tool.agent}}` (`TypeName`) and `Model: "{{tier.deep}}"`
(both tiers inherit the session's model unless the owner says otherwise), or paste the role file's body.

<!-- @endif -->

How to dispatch each role is in `references/hosts.md`; `references/models.md` maps each tier to every host's
models. Read hosts.md once at the start, and `references/shared-machine.md` when workers share one machine.
To add lanes on another machine, hand batches of tasks to a child coordinator there
(`references/child-coordinators.md`); a session told it is a child follows that reference's child column.

| Role     | Tier                                                   | Writes                                                 |
| -------- | ------------------------------------------------------ | ------------------------------------------------------ |
| planner  | deep, always                                           | plans, rescoped plans                                  |
| delegate | fast for rote work; deep for complex work              | code and check runs on its own branch, in its worktree |
| reviewer | deep, another model family when available; once a wave | a verdict per check, a judgement per goal              |

A task gets one browser check: its delegate's, whose evidence the reviewer reuses (`references/hosts.md`).

## Setup

1. Read `.agents/coordinator.md` if it exists. It holds the base branch, max lanes, the task and wave checks, Push,
   and provision and teardown commands. `references/config.md` documents each setting and its default.
2. Run `scripts/ledger status` and resume from it: it gives each open task's state and tier, enough to dispatch.
   Read a task (`ledger show <task> --brief`) only for what status lacks. With no run, import starts one.
3. Check what is already running (live workers, `logic-wt list`); never give a task two workers. Release stale
   lanes and check the disk (`references/sessions.md`, At setup). None survive a restart: redispatch `building` and
   `fixing` tasks to delegates and a `verifying` wave to a reviewer, then start `ready` ones up to max lanes.

## The loop

1. **Plan.** Import a plan the owner or a planning session sent you as is. If there is no plan, dispatch a planner with the goal and a path in the plan dir (default
   `.agents/plans/`, never committed). It replies with the path, the task list, and the waves. Run
   `scripts/ledger import <plan>`: it opens the run if needed, files goals under it and tasks under their goal as `planned`, and
   prints each task's reference. Nothing is committed.
2. **Delegate.** Fast-forward the base branch. Then for each task in the wave whose dependencies are `merged`, up to max lanes:
   - create a worktree with `logic-wt create <task>`, which prints its path;
   - dispatch a delegate on the tier the plan gives, with the task reference (`scripts/ledger ref <task>`) and the
     worktree path, never the plan text: workers read their own task;
   - `scripts/ledger state <task> building`.
3. **Pass.** Post the delegate's saved reply: `ledger note <task> --from <worktree> --head "Delegate (<tier>),
<branch>, <sha>"`. Set `passed` when every check names a command with a recorded run on the final commit and
   none is FAIL, else send the gap back to it. Run a check left UNVERIFIED for a deploy right after it.
4. **Integrate.** When the whole wave is `passed`, create an integration worktree (`logic-wt create <wave>`), run
   `logic-wt land <task> --into <prefix><wave>` for each task (it rebases and fast-forwards), and dispatch a delegate
   to run the wave check there, once, fixing trivial breakage only. If a land refuses or
   conflicts, a delegate runs `git rebase <prefix><wave>` in the task's worktree, resolves it, reruns the task's
   checks and commits; then land it again.
5. **Review.** Set the wave's tasks `verifying`; dispatch one reviewer on the integration worktree with the task
   references, the plan's goal, and where runs and browser evidence are (paths, no verdicts). Post its reply on
   the run (`--head "Wave <w> review round n: PASS|FAIL"`) and each `review-<task>.md` on its task (`--head "Review round n: ..."`).
6. **Fix.** A task with any FAIL, UNVERIFIED, MISSES, or UNJUDGED goes back to its delegate (`fixing --round n`)
   with only its reference and those lines; new design intent goes through the planner. Land the fix; the reviewer
   rechecks it. After a second failed review a planner rescopes it: import, drop the old task, rebuild the branch.
7. **Land.** When every check is PASS and every judged goal is MEETS or CLOSE (`ledger status` lists CLOSE lines),
   `git merge --ff-only <prefix><wave>` on the base branch, then `scripts/ledger land <wave> <sha> <tasks...> --check
"<one line>"` and `logic-wt remove` each task and integration worktree. Only the base branch remains.
8. **Milestone.** Dispatch the reviewer on the milestone's criteria on the base branch. For judged goals, get a
   second look from another model when one is available, then show the owner the result next to the reference,
   with each CLOSE (the questionnaire skill builds that page). The owner decides; record it as owner notes (rule 10).
9. **Repeat** with the next wave. Push as the Push setting says. Keep `ledger now -` current. At about 200k tokens,
   hand over to a fresh session (`references/sessions.md`); never say "safe to restart" while a worker runs.

## Stopping

Stop only when one of these is true:

- a credential or account is missing;
- the base branch is broken and a delegate could not fix it.

Set the task `blocked`, post the reason with `ledger note`, run `omsg send owner "<task ref>: <what you need; what waits>"`,
and keep running every task that does not depend on it. When nothing runnable is left, report in five lines or fewer:
what merged, what is blocked and why, what waits on it, and the exact credential or fix you need.

## Finishing

When every task is `merged` and the milestone review passes:

1. Commit every still-true fact the work turned up (an id, a setting, why the code is built so) to a runbook, contract
   or AGENTS.md. Never commit what the owner said about a task as a rule: only standing owner notes become rules (rule
   10). Then close the run with a one-line result and delete its plan files (and `.agents/ledger.md`).
2. Report to the owner: what merged, and anything left for them.

## Reading worker replies

- Ask workers for replies of ten lines or fewer, with file paths instead of pasted output. Never retype a reply.
- If a reply is unclear, ask the worker a follow-up question. Do not open the file yourself.
- A task moves to `passed` on its delegate's report when every check names a command with a recorded run on the
  final commit. The wave review is the independent gate before landing. A cause a delegate names is a claim.

## Helpers

`logic-wt` is on PATH; the worktrees skill documents its commands, settings and Windows form. `scripts/ledger` (in
this SKILL.md's directory) is bash: on Windows run it from Git Bash. Its commands are in `references/ledger.md`.

## References

- `references/child-coordinators.md`: lanes on another machine through a child coordinator session.
- `references/sessions.md`: setup hygiene (stale lanes, disk) and handing over to a fresh session.
- `references/why-delegate.md`: the sources behind one delegate per task and one review per wave.
- `references/hosts.md`: how to dispatch each role on this host.
- `references/owner-notes.md`: how far the owner's words reach, and how to record them.
- `roles/`: the planner, delegate and reviewer prompts.
- `references/models.md`: which model each tier means on each host.
- `references/ledger.md`: the ledger helper, its labels, layouts and status output.
- `references/config.md`: the `.agents/coordinator.md` settings.
