# Dispatching workers on Codex

The role prompts are in this skill's folder: `roles/planner.md`, `roles/delegate.md` and `roles/reviewer.md`. Each
holds the role's prompt body, with no frontmatter.

Every dispatch prompt names two things: the task reference that `scripts/ledger ref <task>` prints (an issue,
`owner/repo#n`, which the worker reads itself with `gh issue view <n> -R <owner/repo> --json title,body --jq
'.title, .body'`; or in file mode `<plan path>#<task>`) and the worktree path. Never paste the plan text. Ask for a
reply of ten lines or fewer, also saved to the worktree's `ledger-reply.md` (`ledger.md`, Writing cheaply).

| Role     | Tier                                                                     |
| -------- | ------------------------------------------------------------------------ |
| planner  | deep, always                                                             |
| delegate | fast for rote or straightforward work; deep otherwise                    |
| reviewer | deep, from another model family than the delegates when one is available |

`models.md` gives the model name for each tier on each host. A delegate may start fast-tier helpers of its own for
context-heavy chores; you never dispatch them.

The reviewer gets the integration worktree, the task references, the spec (the plan's goal or the milestone's
criteria) and where runs and evidence are recorded, never the delegates' replies. When the delegates ran on one
family, run the reviewer on another through an external worker (External workers, below), with "do not edit
files" in the task.

## Codex

- The installer adds the roles as Codex custom agents named `planner`, `delegate` and `reviewer`. Dispatch one with
  `spawn_agent`, `agent_type: "<role>"` and the task as the `message`, then wait for it with `wait_agent`.
- If the role is not an installed custom agent, read `roles/<role>.md` and pass its body as the start of the
  worker's prompt instead.
- Pick each worker's model and effort by tier: deep is `gpt-6.2-sol` with effort `high`, fast is
  `gpt-6-luna` with effort `medium`.
- Without spawn tools, run a worker as a separate process from inside the worktree:
  `logic-codex exec -C <worktree> -m <model> "<role prompt + task>"`. Start Codex and agy only through
  `logic-codex` and `logic-agy`: they always run the worker unsandboxed with no approval prompts and log the launch.
- Codex has no fork: every worker starts fresh, so put what it needs in the prompt.
- Do not use Codex's own worktree mode. Delegates work in the worktree `logic-wt` made.

## Browser checks

A task gets at most one browser check, and only when its criteria need a page; the plan may name the run
against a URL. The delegate runs it, saves a screenshot per flow in one folder and names that folder in its reply
(`Browser evidence: <folder>`). Give the wave reviewer each task's folder with the task references: it reads the
screenshots itself and drives the browser only for a criterion they do not cover or that it doubts. You do not
drive the browser or dispatch browser-buddy for a worker.

A worker that needs the app running starts it, and stops it before it replies: with the repo's `App up` and
`App down` commands when `.agents/coordinator.md` names them. Workers read that file in their own worktree, so
when it is not committed, put its `Task check`, `App up` and `App down` lines in each dispatch, and its wave
check line in the dispatch of the delegate that integrates a wave: the `Wave check` line, or the `Check command`
line when the file has only that older key.

- Codex: a worker running as a subagent usually cannot start another, so it drives the logic-browser CLI
  itself. Where a worker can dispatch the `browser-buddy` agent, it hands it a written brief instead.

## The index reader

The reader that keeps `ledger index` current (`ledger.md`, Reading cheaply) needs no judgement, so it runs on the
host's lightest model:

- Codex: a default agent on `gpt-6-luna` at effort `medium`.

## No subagents

If the host cannot run workers, play each role yourself, one after another:

1. Read the role's `roles/<role>.md` and follow it for that step only.
2. Keep each role's output in its file (plan, commit, review report) so the next role starts from the file, not
   from memory.
3. Still use one worktree per task and still run every acceptance command.

Say in every report to the owner that the review was not independent: the same agent built and reviewed the
work.
