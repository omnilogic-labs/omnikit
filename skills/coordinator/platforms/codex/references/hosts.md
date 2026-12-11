# Dispatching workers on Codex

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

## Codex

- The installer adds the roles as Codex custom agents named `planner`, `delegate` and `reviewer`. Dispatch one with
  `spawn_agent`, `agent_type: "<role>"` and the task as the `message`, then wait for it with `wait_agent`.
- If the role is not an installed custom agent, read `roles/<role>.md` and pass its body as the start of the
  worker's prompt instead.
- Without spawn tools, run a worker as a separate process from inside the worktree:
  `logic-codex exec -C <worktree> -m <model> "<role prompt + task>"`. Start Codex and agy only through
  `logic-codex` and `logic-agy`: they always run the worker unsandboxed with no approval prompts and log the launch.
- Codex has no fork: every worker starts fresh.
- Do not use Codex's own worktree mode. Delegates work in the worktree `logic-wt` made.

## Browser checks

Give the wave reviewer each task's browser evidence folder with the task references. You do not drive the browser
or dispatch browser-buddy for a worker.

Workers read `.agents/coordinator.md` in their own worktree. When it is not committed there, `ledger brief` adds its
`Task check`, `App up` and `App down` lines, and for `--role integrate` its `Wave check` line.

## The index reader

The reader that keeps `ledger index` current (`ledger.md`, Reading cheaply) needs no judgement, so it runs on the
host's lightest model:

- Codex: a default agent on `gpt-6.2-sol` at effort `medium`.

## No subagents

If the host cannot run workers, play each role yourself, one after another:

1. Read the role's `roles/<role>.md` and follow it for that step only.
2. Keep each role's output in its file (plan, commit, review report) so the next role starts from the file, not
   from memory.

Say in every report to the owner that the review was not independent: the same agent built and reviewed the
work.
