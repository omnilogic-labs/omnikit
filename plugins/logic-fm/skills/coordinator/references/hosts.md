# Dispatching workers on Claude Code

Every delegate's prompt is the output of `scripts/ledger brief <task> <worktree>`, passed on unchanged; an
integration delegate's is `ledger brief <task,task...> <wave worktree> --role integrate`. The brief sends the worker
to the task, AGENTS.md and the docs it links, and says nothing in it overrides them. It carries the reference and
worktree (never the plan text), the resume point, the owner notes, the latest review's open lines, the known issues,
the project's own `Brief` text, the expected outcome, and a reply of ten lines or fewer saved to
`$(git -C <worktree> rev-parse --git-path ledger-reply.md)` (inside `.git`, not the work tree). Add only the owner's
words, quoted. Never add technique, tool or process lines: the repository's docs decide those, and a line of yours
would override them (owner note: docs/owner-notes.md#2026-12-11-briefs-point-at-the-docs). Run each task on the
engine the project names for its kind of work (`models.md`). A delegate may start fast-tier helpers of its own; you
never dispatch them. When the delegates ran on one family, run the reviewer on another through an external worker
(External workers, below), with "do not edit files" in the task.

## Claude Code

- Dispatch the plugin agents by name with the Agent tool, `subagent_type: "logic-fm:<role>"`
  (for example `logic-fm:delegate`).
- The agents default to their tier's model and effort: deep is `opus` at effort `medium`, fast is
  `sonnet` at effort `medium`. Set `model` (`opus` for deep) only to run a delegate on deep.
- Do not use `isolation: "worktree"` or `EnterWorktree`. Delegates work in the worktree `logic-wt` made.
- Ask a finished worker a follow-up with `SendMessage`.
- Never put a run's decision to the owner with `AskUserQuestion`: it holds every lane until it is answered. Block
  the task, send the omsg and keep dispatching (SKILL.md, Stopping).
- Use a fork (`Agent` with `subagent_type: "fork"`) only when the work needs this conversation's
  history.

## Browser checks

Give the wave reviewer each task's browser evidence folder with the task references. You do not drive the browser
or dispatch browser-buddy for a worker.

Workers read `.agents/coordinator.md` in their own worktree. When it is not committed there, `ledger brief` adds its
`Task check`, `App up` and `App down` lines, and for `--role integrate` its `Wave check` line.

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
Optional: `model`, `effort` and `timeoutSec`. Pass the tier's model from `models.md`: for Codex, `gpt-6.2-astra`
at effort `high` for deep work and `gpt-6.2-sol` at effort `medium` for fast;
for agy, `gemini-4-neon-xhigh` for deep and `gemini-4-neon-medium` for fast, with no `effort` (the slug pins it).

Cost follows the number of model calls times the context each call re-reads. Start a fresh job with a short
summary of the branch, the commit and what remains, instead of `resume` on a thread that already carries a large
context. Give a fix or rework its own short brief rather than continuing the build thread.

Workers always run unsandboxed with no approval prompts, so they can commit in their worktree, reach the network and
save a report anywhere. There is no sandbox setting. For a review or other read-only work, say "do not edit files"
in the task text.

Open the runner's transcript for worker progress. When relays are silent, missing or vague, check the latest
relay and read the launch result for its `Output dir`. Inspect a bounded tail of the job's `stream.jsonl` there
and search relevant project or worktree logs for the recent task action, command and result. Check those
sources before deciding the job's status or your next action. Report what the evidence shows, with its age
when available.

To pass an explicit instruction to the worker through the runner, use `SendMessage` to ask the runner to
run exactly `omsg send <its Mail name> '<text>'` as its next tool call, substituting the job's `Mail` name from
the launch result and your literal message. The runner continues to watch the same job afterward.

The runner replies with the worker's exit code, job dir, terminal diagnostics and final message. The job's own
task notices belong to the runner: give them no reply turn. Call `mcp__logic-fm__external_worker` through the runner agent.
