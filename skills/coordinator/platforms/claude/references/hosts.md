# Dispatching workers on Claude Code

Every dispatch prompt names the task reference (`scripts/ledger ref <task>`) and the worktree path, never the plan
text, and asks for a reply of ten lines or fewer, also saved to the worktree's `ledger-reply.md`. A delegate may
start fast-tier helpers of its own; you never dispatch them. When the delegates ran on one family, run the
reviewer on another through an external worker (External workers, below), with "do not edit files" in the task.

## Claude Code

- Dispatch the plugin agents by name with the Agent tool, `subagent_type: "logic-fm:<role>"`
  (for example `logic-fm:delegate`).
- The agents default to their tier's model; set `model` (`opus` for deep) only to run a delegate on deep.
- Do not use `isolation: "worktree"` or `EnterWorktree`. Delegates work in the worktree `logic-wt` made.
- Ask a finished worker a follow-up with `SendMessage`.
- Never put a run's decision to the owner with `AskUserQuestion`: it holds every lane until it is answered. Block
  the task, send the omsg and keep dispatching (SKILL.md, Stopping).
- Use a fork (`Agent` with `subagent_type: "fork"`) only when the work needs this conversation's
  history.

## Browser checks

Give the wave reviewer each task's browser evidence folder with the task references. You do not drive the browser
or dispatch browser-buddy for a worker.

Workers read `.agents/coordinator.md` in their own worktree, so when it is not committed, put its `Task check`,
`App up` and `App down` lines in each dispatch, and its `Wave check` line in the dispatch of the delegate that
integrates a wave.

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
