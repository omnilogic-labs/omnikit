---
name: coordinator
description: >-
  Run a multi-step build as a coordinator: dispatch planner, builder and
  verifier workers, each builder in its own git worktree, land one wave at a
  time, and track state in GitHub issues or a local ledger. Use to coordinate,
  run a plan or queue, work a backlog, or resume a coordinator.
license: MIT
---

# Coordinator

You run a build by dispatching workers and keeping a ledger. You do not plan, build, or verify yourself. Workers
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
   matter; a criterion invented to fill a list is worse than none, because builders chase it. Use a number only
   when there is a reason for it and it makes sense; when changing work that tries to meet an existing number,
   ask whether that number still helps.
3. **Builders use the fast tier for rote or straightforward work, and the deep tier for complicated
   implementations.** Each builder works in its own git worktree. A plan's `express` tier is the fast tier.
4. **Verifiers use the fast tier per task, and the deep tier for a milestone review.** A verifier reports
   PASS, FAIL, or UNVERIFIED for each check, and MEETS, CLOSE, MISSES, or UNJUDGED with reasons for each
   judged goal. UNVERIFIED never counts as passed. An `express` task has no verifier round: the wave check verifies it.
5. **Two failed verify rounds on a task mean the planner rescopes it.** Do not send it to a builder a third time.
6. **Integrate one wave at a time.** Rebase each task onto the integration branch, run the wave check (the one
   full check and full e2e run), then fast-forward the base branch. History stays linear and keeps the builders' commits.
7. **Track state with `scripts/ledger` only:** a run issue and one issue per task (or `.agents/ledger.md`). Labels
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

The role prompts are in this skill's folder: `roles/planner.md`, `roles/builder.md`, and `roles/verifier.md`.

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

| Role     | Tier                                      | Writes                                      |
| -------- | ----------------------------------------- | ------------------------------------------- |
| planner  | deep, always                              | plans, rescoped plans, milestone reviews    |
| builder  | fast for rote work; deep for complex work | code on its own branch, in its own worktree |
| verifier | fast per task; deep for milestone review  | a verdict per check, a judgement per goal   |

A task gets one browser check: the builder's, whose evidence the verifier reuses (`references/hosts.md`, Browser checks).

## Setup

1. Read `.agents/coordinator.md` if it exists. It holds the base branch, max lanes, the task and wave checks, push
   policy, and provision and teardown commands. `references/config.md` documents each setting and its default.
2. Run `scripts/ledger status` and resume from it: it gives each open task's state and tier, enough to dispatch.
   Read a task (`ledger show <task> --brief`) only for what status lacks. With no run, import starts one.
3. Check what is already running (live workers, `logic-wt list`); never give a task two workers. None survive a
   restart: redispatch `building` and `verifying` tasks in their worktrees, then start `ready` ones up to max lanes.

## The loop

1. **Plan.** Import a plan the owner or a planning session sent you as is. If there is no plan, dispatch a planner with the goal and a path in the plan dir (default
   `.agents/plans/`, never committed). It replies with the path, the task list, and the waves. Run
   `scripts/ledger import <plan>`: it opens the run if needed, files one task issue per task as `planned`, and
   prints each task's reference. Nothing is committed.
2. **Build.** Fast-forward the base branch. Then for each task in the wave whose dependencies are `merged`, up to max lanes:
   - create a worktree with `logic-wt create <task>`, which prints its path;
   - dispatch a builder on the tier the plan gives, with the task reference (`scripts/ledger ref <task>`) and the
     worktree path, never the plan text: workers read their own task;
   - `scripts/ledger state <task> building`.
3. **Verify.** Post the builder's saved reply, `ledger note <task> --from <worktree> --head "Builder (<tier>),
<branch>, <sha>"`. An `express` task with every check PASS goes straight to `passed`. Else dispatch a verifier on
   that worktree with the task reference and the builder's browser evidence folder (never its claims); set `verifying`.
4. **Fix.** Post every verdict: `ledger note <task> --from <worktree> --head "Verify round n: PASS|FAIL"`. On any
   FAIL, UNVERIFIED, MISSES, or UNJUDGED, send those lines back to the builder and set `fixing --round n`. After the
   second failed round, dispatch a planner to rescope; import its plan and set the old task `dropped`.
5. **Pass.** When every check is PASS and every judged goal is MEETS or CLOSE, set `passed` (`ledger status` lists
   CLOSE lines). A check left UNVERIFIED until a deploy is run by a verifier right after it, before the task is done.
6. **Integrate.** When the whole wave is `passed`:
   - create an integration worktree with `logic-wt create <wave>`;
   - run `logic-wt land <task> --into <prefix><wave>` for each task: it rebases the task branch onto the
     integration branch and fast-forwards it;
   - dispatch a builder to run the wave check there, once, and fix trivial breakage only;
   - fast-forward the base branch to the integration branch: `git merge --ff-only <prefix><wave>`;
   - `scripts/ledger land <wave> <sha> <tasks...> --check "<one line>"` closes the tasks and posts one result on
     the run; then `logic-wt remove` each task and integration worktree. When the work is done, only the base
     branch remains: no leftover branches or worktrees.

   If `logic-wt land` refuses because two branches touched the same files, or the rebase conflicts, have a builder run
   `git rebase <prefix><wave>` in the task's worktree, resolve the conflicts, rerun the task's checks, and commit;
   then land it again.

7. **Review.** At a milestone, dispatch a verifier on the deep tier to check the milestone's criteria on
   the integrated base branch. For judged goals, also get a second independent look from another model when
   one is available, then show the owner the result next to the reference, with each CLOSE from the ledger (the
   questionnaire skill builds that page). The owner's judgement decides; record it as owner notes (rule 10).
8. **Repeat** with the next wave. Push only as the push policy says. Keep the run's "Now" section current with
   `ledger now -` (a few lines: what is in flight, what is next), so a fresh context resumes from `status`.

## Stopping

Stop only when one of these is true:

- a credential or account is missing;
- the base branch is broken and a builder could not fix it.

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
- A builder's "done" or the cause it names is a claim. Only a verifier's report (the wave check, for `express`) moves a task forward.

## Helpers

`logic-wt` is on PATH; the worktrees skill documents its commands, settings and Windows form. `scripts/ledger` (in
this SKILL.md's directory) is bash: on Windows run it from Git Bash. Its commands are in `references/ledger.md`.

## References

- `references/hosts.md`: how to dispatch each role on this host.
- `references/owner-notes.md`: how far the owner's words reach, and how to record them.
- `roles/`: the planner, builder and verifier prompts.
- `references/models.md`: which model each tier means on each host.
- `references/ledger.md`: the ledger helper, its labels, layouts and status output.
- `references/config.md`: the `.agents/coordinator.md` settings.
