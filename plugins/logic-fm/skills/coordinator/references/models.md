# Model tiers

The coordinator names two tiers, never a model. This file is the only place a tier becomes a model name.

A plan may also write `express` as a task's tier: that is the fast tier, with no wave review of the task, not a third model.

When the project names an engine for a kind of work (in its `AGENTS.md` or `.agents/coordinator.md`), route each
task of that kind there. Split a task that mixes kinds, such as asset work and code, into one task per kind.

These are the kit's defaults. A repo that wants other models (another model family, a stronger model, other
efforts) names them under `Models` in its own `.agents/coordinator.md` (`config.md`), and the coordinator follows
that file over this table (owner note: docs/owner-notes.md#2026-12-08-model-lineup).

| Tier | Claude Code               | Codex                          | Antigravity (agy)      |
| ---- | ------------------------- | ------------------------------ | ---------------------- |
| deep | `opus`, effort `medium`   | `gpt-6.3-astra`, effort `high` | `gemini-4-neon-xhigh`  |
| fast | `sonnet`, effort `medium` | `gpt-6.2-sol`, effort `medium` | `gemini-4-neon-medium` |

Not used by default: Claude `haiku` (lighter than `sonnet`), for the index reader
(`hosts.md`).

Last checked 2026-12-12: Codex moved to `gpt-6.3-astra` (deep) and `gpt-6.2-sol` (fast), agy fast to
`gemini-4-neon-medium`, Claude efforts set per tier, and the stronger Claude and frontier Codex models left the table.
Codex deep is now `gpt-6.3-astra` (owner note: docs/owner-notes.md#2026-12-12-codex-deep-model).

## Where each name is used

- Claude Code: the `model` on the Agent call; the agents default to deep for planner and reviewer, fast for the
  delegate. Each agent file carries its tier's `effort`, unless the agent sets its own.
- Codex: `logic-codex exec -m <model> -c model_reasoning_effort=<effort>`, or the `model` and `effort` fields of the
  `external_worker` tool (external reviews use `gpt-6.3-astra` at effort `xhigh`).
- agy: `logic-agy --model <model>`, or the `model` field of the `external_worker` tool. The deep and fast slugs
  differ only in the effort they pin, so the slug picks the effort: never pass `--effort` with it. `agy models`
  lists what the account has. A subagent's `model:` field (and
  `invoke_subagent`'s `Model`) takes only `inherit`, `flash_lite`, `flash` or `pro`: use
  `inherit` for both tiers, and `flash_lite` for a subagent that only runs a CLI command. So the
  deep and fast efforts apply only where agy runs through its CLI; in-session subagents inherit the session's model.
