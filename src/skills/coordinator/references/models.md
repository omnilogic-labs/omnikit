# Model tiers

The coordinator names two tiers, never a model. This file is the only place a tier becomes a model name.

A plan may also write `express` as a task's tier: that is the fast tier, with no wave review of the task, not a third model.

When the project names an engine for a kind of work (in its `AGENTS.md` or `.agents/coordinator.md`), route each
task of that kind there. Split a task that mixes kinds, such as asset work and code, into one task per kind.

| Tier | Claude Code            | Codex                                                 | Antigravity (agy)  |
| ---- | ---------------------- | ----------------------------------------------------- | ------------------ |
| deep | `{{claude.tier.deep}}` | `{{codex.tier.deep}}`, effort `{{codex.effort.deep}}` | `{{agy.cli.deep}}` |
| fast | `{{claude.tier.fast}}` | `{{codex.tier.fast}}`, effort `{{codex.effort.fast}}` | `{{agy.cli.fast}}` |

Not used by default: Claude `{{claude.alt.stronger}}` (more capable than `{{claude.tier.deep}}`) and `{{claude.alt.lighter}}` (lighter than `{{claude.tier.fast}}`); Codex
`{{codex.alt.frontier}}` (frontier). Use one only when the owner asks for it.

## Where each name is used

- Claude Code: the `model` on the Agent call; the agents default to deep for planner and reviewer, fast for the
  delegate.
- Codex: `logic-codex exec -m <model> -c model_reasoning_effort=<effort>`, or the `model` and `effort` fields of the
  `external_worker` tool (external reviews use `{{codex.review.model}}` at effort `{{codex.review.effort}}`).
- agy: `logic-agy --model <model>`, or the `model` field of the `external_worker` tool. The slugs pin the effort,
  so never pass `--effort`; `agy models` lists what the account has. A subagent's `model:` field (and
  `{{agy.tool.agent}}`'s `Model`) takes only `inherit`, `{{agy.runner.model}}`, `flash` or `pro`: use
  `{{agy.tier.deep}}` for both tiers, and `{{agy.runner.model}}` for a subagent that only runs a CLI command.
