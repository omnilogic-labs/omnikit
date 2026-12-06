# Model tiers

The coordinator names two tiers, never a model. This file is the only place a tier becomes a model name. Edit
it when a host ships new models.

- **deep:** the model we trust with planning, hard builds and wave and milestone reviews. It is our usual choice for
  careful work, not necessarily the most capable model the host offers.
- **fast:** the model for rote tasks and a delegate's helpers. It is cheaper and quicker, not necessarily
  the smallest model the host offers.

A plan may also write `express` as a task's tier: that is the fast tier, with no wave review of the task, not a third model.

| Tier | Claude Code            | Codex                                                 | Antigravity (agy)  |
| ---- | ---------------------- | ----------------------------------------------------- | ------------------ |
| deep | `{{claude.tier.deep}}` | `{{codex.tier.deep}}`, effort `{{codex.effort.deep}}` | `{{agy.cli.deep}}` |
| fast | `{{claude.tier.fast}}` | `{{codex.tier.fast}}`, effort `{{codex.effort.fast}}` | `{{agy.cli.fast}}` |

Not used by default: Claude `{{claude.alt.stronger}}` (more capable than `{{claude.tier.deep}}`) and `{{claude.alt.lighter}}` (lighter than `{{claude.tier.fast}}`); Codex
`{{codex.alt.frontier}}` (frontier). Use one only when the owner asks for it.

## Where each name is used

- Claude Code: the `model` on the Agent call, and the `model:` line in each `agents/<role>.md` (planner and reviewer
  `{{claude.tier.deep}}`; delegate `{{claude.tier.fast}}`). Keep those lines in step with this table.
- Codex: `logic-codex exec -m <model> -c model_reasoning_effort=<effort>`, or the `model` and `effort` fields of the
  `external_worker` tool (external reviews use `{{codex.review.model}}` at effort `{{codex.review.effort}}`).
- agy: `logic-agy --model <model>`, or the `model` field of the `external_worker` tool. The CLI model slugs already pin the
  reasoning effort, so never pass `--effort` with them. `agy models` lists what the account has. An agy subagent
  file's `model:` field (and `{{agy.tool.agent}}`'s `Model`) takes only `inherit`, `{{agy.runner.model}}`, `flash` or
  `pro`; because `pro` and `flash` are unnamed Gemini models, agent files and worker dispatches use `{{agy.tier.deep}}`
  for both tiers so the parent session's model decides, and `{{agy.runner.model}}` for a subagent that only runs a CLI
  command.

Last checked 2026-12-05 against `agy models` (agy deep and review moved to gemini-4-neon-xhigh, fast to gemini-4-neon-xhigh; Codex unchanged since 2026-11-17, deep and review gpt-6.2-sol).
