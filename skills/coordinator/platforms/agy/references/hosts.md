# Dispatching workers on Antigravity (agy)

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

## Antigravity (agy)

- The installer adds the roles as agy agents named `planner`, `delegate` and `reviewer` (in
  `~/.gemini/config/agents`), each with its own tool allowlist; `agy agents` lists what is installed. Dispatch one
  with `invoke_subagent`: `TypeName: "<role>"`, `Model: "inherit"`, a short `Role` title, and the task as the
  `Prompt`. Calls run in parallel; each reports back when done, and `send_message` reaches a running one.
- Both tiers use `Model: "inherit"` (so workers inherit the session's model) unless the owner asks for another
  setting (`flash_lite`, `flash` or `pro`).
- If the role is not an installed agent (`invoke_subagent` answers "not found"), read `roles/<role>.md` and pass its
  body as the start of the `Prompt` instead, with `TypeName: "self"`, or define one first with
  `define_subagent`.
- agy has no fork: every worker starts fresh.
- Leave `Workspace` at `inherit` (the current directory) and point the worker at its worktree path. Do not use
  `branch` or `share`, which make their own workspace.
- For an external review (agy on `gemini-4-neon-xhigh` or Codex on `gpt-6.2-astra`), dispatch a relay
  subagent with `invoke_subagent` (`TypeName: "self"`, `Model: "flash_lite"`) whose only job is to
  run the one CLI command (`logic-agy --model gemini-4-neon-xhigh -p "<prompt>" > <out>` or
  `logic-codex exec -m gpt-6.2-astra -c model_reasoning_effort=xhigh -C <worktree> "<prompt>" > <out>`,
  with "do not edit files" in the prompt; the wrappers always run unsandboxed),
  wait for it to finish, save the output to a file, and return the file path and exit code.

## Browser checks

Give the wave reviewer each task's browser evidence folder with the task references. You do not drive the browser
or dispatch browser-buddy for a worker.

Workers read `.agents/coordinator.md` in their own worktree. When it is not committed there, `ledger brief` adds its
`Task check`, `App up` and `App down` lines, and for `--role integrate` its `Wave check` line.

## The index reader

The reader that keeps `ledger index` current (`ledger.md`, Reading cheaply) needs no judgement, so it runs on the
host's lightest model:

- Antigravity: a `self` agent with `Model: "flash_lite"`.

## No subagents

If the host cannot run workers, play each role yourself, one after another:

1. Read the role's `roles/<role>.md` and follow it for that step only.
2. Keep each role's output in its file (plan, commit, review report) so the next role starts from the file, not
   from memory.

Say in every report to the owner that the review was not independent: the same agent built and reviewed the
work.
