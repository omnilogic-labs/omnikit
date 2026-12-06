# Model tiers

The coordinator names two tiers, never a model. This file is the only place a tier becomes a model name. Edit
it when a host ships new models.

- **deep:** the model we trust with planning, hard builds and wave and milestone reviews. It is our usual choice for
  careful work, not necessarily the most capable model the host offers.
- **fast:** the model for rote tasks and a delegate's helpers. It is cheaper and quicker, not necessarily
  the smallest model the host offers.

A plan may also write `express` as a task's tier: that is the fast tier, with no wave review of the task, not a third model.

| Tier | Claude Code | Codex                         | Antigravity (agy)     |
| ---- | ----------- | ----------------------------- | --------------------- |
| deep | `opus`      | `gpt-6.2-sol`, effort `high`  | `gemini-4-neon-xhigh` |
| fast | `sonnet`    | `gpt-6-luna`, effort `medium` | `gemini-4-neon-xhigh` |

Not used by default: Claude `fable` (more capable than `opus`) and `haiku` (lighter than `sonnet`); Codex
`gpt-6-astra` (frontier). Use one only when the owner asks for it.

## Where each name is used

- Claude Code: the `model` on the Agent call, and the `model:` line in each `agents/<role>.md` (planner and reviewer
  `opus`; delegate `sonnet`). Keep those lines in step with this table.
- Codex: `logic-codex exec -m <model> -c model_reasoning_effort=<effort>`, or the `model` and `effort` fields of the
  `external_worker` tool (external reviews use `gpt-6.2-sol` at effort `xhigh`).
- agy: `logic-agy --model <model>`, or the `model` field of the `external_worker` tool. The CLI model slugs already pin the
  reasoning effort, so never pass `--effort` with them. `agy models` lists what the account has. An agy subagent
  file's `model:` field (and `invoke_subagent`'s `Model`) takes only `inherit`, `flash_lite`, `flash` or
  `pro`; because `pro` and `flash` are unnamed Gemini models, agent files and worker dispatches use `inherit`
  for both tiers so the parent session's model decides, and `flash_lite` for a subagent that only runs a CLI
  command.

Last checked 2026-12-05 against `agy models` (agy deep and review moved to gemini-4-neon-xhigh, fast to gemini-4-neon-xhigh; Codex unchanged since 2026-11-17, deep and review gpt-6.2-sol).
