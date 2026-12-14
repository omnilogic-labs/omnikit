# Model tiers

The coordinator names two tiers, never a model. This file is the only place a tier becomes a model name.

A plan may also write `express` as a task's tier: that is the fast tier, with no wave review of the task, not a third model.

When the project names an engine for a kind of work (in its `AGENTS.md` or `.agents/coordinator.md`), route each
task of that kind there. Split a task that mixes kinds, such as asset work and code, into one task per kind.

These are the kit's defaults. A repo that wants other models (another model family, a stronger model, other
efforts) names them under `Models` in its own `.agents/coordinator.md` (`config.md`), and the coordinator follows
that file over this table (owner note: docs/owner-notes.md#2026-12-08-model-lineup).

| Tier | Claude Code                                             | Codex                                                 | Antigravity (agy)  |
| ---- | ------------------------------------------------------- | ----------------------------------------------------- | ------------------ |
| deep | `{{claude.tier.deep}}`, effort `{{claude.effort.deep}}` | `{{codex.tier.deep}}`, effort `{{codex.effort.deep}}` | `{{agy.cli.deep}}` |
| fast | `{{claude.tier.fast}}`, effort `{{claude.effort.fast}}` | `{{codex.tier.fast}}`, effort `{{codex.effort.fast}}` | `{{agy.cli.fast}}` |

Not used by default: Claude `{{claude.alt.lighter}}` (lighter than `{{claude.tier.fast}}`), for the index reader
(`hosts.md`).

Last checked 2026-12-12: Codex moved to `{{codex.tier.deep}}` (deep) and `{{codex.tier.fast}}` (fast), agy fast to
`{{agy.cli.fast}}`, Claude efforts set per tier, and the stronger Claude and frontier Codex models left the table.
Codex deep is now `{{codex.tier.deep}}` (owner note: docs/owner-notes.md#2026-12-12-codex-deep-model).

## Where each name is used

- Claude Code: the `model` on the Agent call; the agents default to deep for planner and reviewer, fast for the
  delegate. Each agent file carries its tier's `effort`, unless the agent sets its own.
- Codex: `logic-codex exec -m <model> -c model_reasoning_effort=<effort>`, or the `model` and `effort` fields of the
  `external_worker` tool (external reviews use `{{codex.review.model}}` at effort `{{codex.review.effort}}`).
- agy: `logic-agy --model <model>`, or the `model` field of the `external_worker` tool. The deep and fast slugs
  differ only in the effort they pin, so the slug picks the effort: never pass `--effort` with it. `agy models`
  lists what the account has. A subagent's `model:` field (and
  `{{agy.tool.agent}}`'s `Model`) takes only `inherit`, `{{agy.runner.model}}`, `flash` or `pro`: use
  `{{agy.tier.deep}}` for both tiers, and `{{agy.runner.model}}` for a subagent that only runs a CLI command. So the
  deep and fast efforts apply only where agy runs through its CLI; in-session subagents inherit the session's model.
