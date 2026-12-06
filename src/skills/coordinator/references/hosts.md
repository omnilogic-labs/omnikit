# Dispatching workers on {{host.label}}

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

<!-- @if claude -->

## Claude Code

- Dispatch the plugin agents by name with the {{tool.agent}} tool, `{{tool.agentType}}: "logic-fm:<role>"`
  (for example `logic-fm:delegate`).
- Set `model` on the call to the tier's model: `{{tier.deep}}` for deep, `{{tier.fast}}` for fast. The agents
  already default to the deep tier for the planner and the reviewer and the fast tier for the delegate, so override
  the model only for a complicated task.
- Run independent workers in one message so they run in parallel. Long ones can run in the background; you are
  notified when they finish.
- Do not use `isolation: "worktree"` or `EnterWorktree`. Delegates work in the worktree `logic-wt` made.
- Ask a finished worker a follow-up with `{{tool.message}}` instead of reading its files.
- Never put a run's decision to the owner with `AskUserQuestion`: it holds every lane until it is answered. Block
  the task, send the omsg and keep dispatching (SKILL.md, Stopping).
- To check what is already running before you dispatch, look at your live background agents.
- A fork (`{{tool.agent}}` with `{{tool.agentType}}: "fork"`) inherits this conversation. Use it, instead of a fresh
  agent, only when the work needs the history.

<!-- @endif -->

<!-- @if codex -->

## Codex

- The installer adds the roles as Codex custom agents named `planner`, `delegate` and `reviewer`. Dispatch one with
  `{{tool.agent}}`, `agent_type: "<role>"` and the task as the `message`, then wait for it with `wait_agent`.
- If the role is not an installed custom agent, read `roles/<role>.md` and pass its body as the start of the
  worker's prompt instead.
- Pick each worker's model and effort by tier: deep is `{{tier.deep}}` with effort `{{effort.deep}}`, fast is
  `{{tier.fast}}` with effort `{{effort.fast}}`.
- Without spawn tools, run a worker as a separate process from inside the worktree:
  `logic-codex exec -C <worktree> -m <model> "<role prompt + task>"`. Start Codex and agy only through
  `logic-codex` and `logic-agy`: they always run the worker unsandboxed with no approval prompts and log the launch.
- Codex has no fork: every worker starts fresh, so put what it needs in the prompt.
- Do not use Codex's own worktree mode. Delegates work in the worktree `logic-wt` made.

<!-- @endif -->

<!-- @if agy -->

## Antigravity (agy)

- The installer adds the roles as agy agents named `planner`, `delegate` and `reviewer` (in
  `~/.gemini/config/agents`), each with its own tool allowlist; `agy agents` lists what is installed. Dispatch one
  with `{{tool.agent}}`: `TypeName: "<role>"`, `Model: "{{tier.deep}}"`, a short `Role` title, and the task as the
  `Prompt`. Calls run in parallel; each reports back when done, and `{{tool.message}}` reaches a running one.
- Both tiers use `Model: "{{tier.deep}}"` (so workers inherit the session's model) unless the owner asks for another
  setting (`{{runner.model}}`, `flash` or `pro`).
- If the role is not an installed agent (`{{tool.agent}}` answers "not found"), read `roles/<role>.md` and pass its
  body as the start of the `Prompt` instead, with `TypeName: "{{tool.selfType}}"`, or define one first with
  `define_subagent`.
- agy has no fork: every worker starts fresh, so put what it needs in the prompt.
- Leave `Workspace` at `inherit` (the current directory) and point the worker at its worktree path. Do not use
  `branch` or `share`, which make their own workspace.
- For an external review (agy on `{{agy.review.model}}` or Codex on `{{codex.review.model}}`), dispatch a relay
  subagent with `{{tool.agent}}` (`TypeName: "{{tool.selfType}}"`, `Model: "{{runner.model}}"`) whose only job is to
  run the one CLI command (`logic-agy --model {{agy.review.model}} -p "<prompt>" > <out>` or
  `logic-codex exec -m {{codex.review.model}} -c model_reasoning_effort={{codex.review.effort}} -C <worktree> "<prompt>" > <out>`,
  with "do not edit files" in the prompt; the wrappers always run unsandboxed),
  wait for it to finish, save the output to a file, and return the file path and exit code. Never pass `--effort` to
  `logic-agy` when the model slug already pins the effort level.

<!-- @endif -->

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

<!-- @if claude -->

- Claude Code: the delegate and reviewer dispatch `logic-fm:browser-buddy` themselves with a written brief
  (URL, goal, flows, login as a file path or an env file and key names, what counts as done, what to report) and
  get a short report back.

<!-- @endif -->

<!-- @if codex,agy -->

- {{host.label}}: a worker running as a subagent usually cannot start another, so it drives the logic-browser CLI
  itself. Where a worker can dispatch the `browser-buddy` agent, it hands it a written brief instead.

<!-- @endif -->

## The index reader

The reader that keeps `ledger index` current (`ledger.md`, Reading cheaply) needs no judgement, so it runs on the
host's lightest model:

<!-- @if claude -->

- Claude Code: a `general-purpose` agent with `model: "{{alt.lighter}}"`, in the background. Use
  `{{tier.fast}}` only if its gists come back wrong.

<!-- @endif -->

<!-- @if codex -->

- Codex: a default agent on `{{tier.fast}}` at effort `{{effort.fast}}`.

<!-- @endif -->

<!-- @if agy -->

- Antigravity: a `{{tool.selfType}}` agent with `Model: "{{runner.model}}"`.

<!-- @endif -->

## No subagents

If the host cannot run workers, play each role yourself, one after another:

1. Read the role's `roles/<role>.md` and follow it for that step only.
2. Keep each role's output in its file (plan, commit, review report) so the next role starts from the file, not
   from memory.
3. Still use one worktree per task and still run every acceptance command.

Say in every report to the owner that the review was not independent: the same agent built and reviewed the
work.

<!-- @if claude -->

## External workers

Any role can be run by Codex or agy. Dispatch one `logic-fm:external-runner` agent per job, always by that full
name (`{{tool.agentType}}: "logic-fm:external-runner"`, never `external-runner` alone), in the background when you run
several. Tell it `engine` (`codex` or `agy`), the `task`, and the worktree path as `cwd`.
Optional: `model`, `effort` and `timeoutSec`.

Workers always run unsandboxed with no approval prompts, so they can commit in their worktree, reach the network and
save a report anywhere. There is no sandbox setting. For a review or other read-only work, say "do not edit files"
in the task text.

The runner shows as a subagent row: open it to see the worker's progress, or run `/workers`. It replies with the
worker's exit code, job dir and final message, so its reply is the answer. Ignore the separate background task
notification for the same job. Never call `{{tool.external}}` yourself: from the main conversation it is refused.

Always pass the worktree path as `cwd`; it defaults to the session root.

<!-- @endif -->
