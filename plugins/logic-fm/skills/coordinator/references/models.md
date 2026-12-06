# Model tiers

The coordinator names two tiers, never a model. This file is the only place a tier becomes a model name.

A plan may also write `express` as a task's tier: that is the fast tier, with no wave review of the task, not a third model.

When the project names an engine for a kind of work (in its `AGENTS.md` or `.agents/coordinator.md`), route each
task of that kind there. Split a task that mixes kinds, such as asset work and code, into one task per kind.

| Tier | Claude Code | Codex                         | Antigravity (agy)     |
| ---- | ----------- | ----------------------------- | --------------------- |
| deep | `opus`      | `gpt-6.2-sol`, effort `high`  | `gemini-4-neon-xhigh` |
| fast | `sonnet`    | `gpt-6-luna`, effort `medium` | `gemini-4-neon-xhigh` |

Not used by default: Claude `fable` (more capable than `opus`) and `haiku` (lighter than `sonnet`); Codex
`gpt-6-astra` (frontier). Use one only when the owner asks for it.

## Where each name is used

- Claude Code: the `model` on the Agent call; the agents default to deep for planner and reviewer, fast for the
  delegate.
- Codex: `logic-codex exec -m <model> -c model_reasoning_effort=<effort>`, or the `model` and `effort` fields of the
  `external_worker` tool (external reviews use `gpt-6.2-sol` at effort `xhigh`).
- agy: `logic-agy --model <model>`, or the `model` field of the `external_worker` tool. The slugs pin the effort,
  so never pass `--effort`; `agy models` lists what the account has. A subagent's `model:` field (and
  `invoke_subagent`'s `Model`) takes only `inherit`, `flash_lite`, `flash` or `pro`: use
  `inherit` for both tiers, and `flash_lite` for a subagent that only runs a CLI command.
