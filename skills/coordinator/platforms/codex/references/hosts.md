# Dispatching workers on Codex

Every dispatch prompt names the task reference (`scripts/ledger ref <task>`) and the worktree path, never the plan
text, and asks for a reply of ten lines or fewer, also saved to
`$(git -C <worktree> rev-parse --git-path ledger-reply.md)` (inside `.git`, not the work tree). Paste the known
issues from the ledger. Run each task on the engine the project names for its kind of work (`models.md`). State the
intent and expected outcome. Instruct workers to use hosted CI only when an acceptance criterion names it, and to
check and report any external wait over 20 minutes. A delegate may start fast-tier helpers of its own; you never
dispatch them. When the delegates ran on one family, run the reviewer on another through an external worker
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

Workers read `.agents/coordinator.md` in their own worktree, so when it is not committed, put its `Task check`,
`App up` and `App down` lines in each dispatch, and its `Wave check` line in the dispatch of the delegate that
integrates a wave.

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
