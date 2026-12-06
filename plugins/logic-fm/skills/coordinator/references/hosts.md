# Dispatching workers on Claude Code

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

## Claude Code

- Dispatch the plugin agents by name with the Agent tool, `subagent_type: "logic-fm:<role>"`
  (for example `logic-fm:delegate`).
- Set `model` on the call to the tier's model: `opus` for deep, `sonnet` for fast. The agents
  already default to the deep tier for the planner and the reviewer and the fast tier for the delegate, so override
  the model only for a complicated task.
- Run independent workers in one message so they run in parallel. Long ones can run in the background; you are
  notified when they finish.
- Do not use `isolation: "worktree"` or `EnterWorktree`. Delegates work in the worktree `logic-wt` made.
- Ask a finished worker a follow-up with `SendMessage` instead of reading its files.
- Never put a run's decision to the owner with `AskUserQuestion`: it holds every lane until it is answered. Block
  the task, send the omsg and keep dispatching (SKILL.md, Stopping).
- To check what is already running before you dispatch, look at your live background agents.
- A fork (`Agent` with `subagent_type: "fork"`) inherits this conversation. Use it, instead of a fresh
  agent, only when the work needs the history.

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

- Claude Code: the delegate and reviewer dispatch `logic-fm:browser-buddy` themselves with a written brief
  (URL, goal, flows, login as a file path or an env file and key names, what counts as done, what to report) and
  get a short report back.

## The index reader

The reader that keeps `ledger index` current (`ledger.md`, Reading cheaply) needs no judgement, so it runs on the
host's lightest model:

- Claude Code: a `general-purpose` agent with `model: "haiku"`, in the background. Use
  `sonnet` only if its gists come back wrong.

## No subagents

If the host cannot run workers, play each role yourself, one after another:

1. Read the role's `roles/<role>.md` and follow it for that step only.
2. Keep each role's output in its file (plan, commit, review report) so the next role starts from the file, not
   from memory.
3. Still use one worktree per task and still run every acceptance command.

Say in every report to the owner that the review was not independent: the same agent built and reviewed the
work.

## External workers

Any role can be run by Codex or agy. Dispatch one `logic-fm:external-runner` agent per job, always by that full
name (`subagent_type: "logic-fm:external-runner"`, never `external-runner` alone), in the background when you run
several. Tell it `engine` (`codex` or `agy`), the `task`, and the worktree path as `cwd`.
Optional: `model`, `effort` and `timeoutSec`.

Workers always run unsandboxed with no approval prompts, so they can commit in their worktree, reach the network and
save a report anywhere. There is no sandbox setting. For a review or other read-only work, say "do not edit files"
in the task text.

The runner shows as a subagent row: open it to see the worker's progress, or run `/workers`. It replies with the
worker's exit code, job dir and final message, so its reply is the answer. Ignore the separate background task
notification for the same job. Never call `mcp__logic-fm__external_worker` yourself: from the main conversation it is refused.

Always pass the worktree path as `cwd`; it defaults to the session root.
