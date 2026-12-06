# logic.fm plugin

One plugin carrying every logic.fm skill and agent.

`skills/` and `agents/` here are generated from `src/` by `bun run build`. Do not edit them; edit `src/` and rebuild.

## Skills

- `logic-browser`: drive Vercel Labs' agent-browser CLI through `bin/logic-browser` (snapshot-ref workflow, sessions, gotchas).
- `artistic-vision`: Gemini-powered image intelligence plus Sharp-powered local image processing.
- `bughunt`: dispatch bughunter agents that each find, fix and retest a bug in their own worktree.
- `coordinator`: run multi-step work through planner, delegate, and reviewer agents.
- `omsg`: message the owner and other agent sessions with the `omsg` command.
- `onepassword`: reliable secret retrieval from 1Password through the `op` CLI.
- `plain-writing`: how to write prose a reader understands on the first pass.
- `primer`: turn a vague product idea into a build brief, task files, and a build run.
- `questionnaire`: build a decision questionnaire page from JSON, with a paste-back answer block.
- `render`: Render.com blueprints, SSH, hosting model, and REST API.

## Agents and binaries

- `agents/`: `planner`, `delegate`, `reviewer`, `external-runner`, `bughunter` (finds, fixes and retests one bug in its own worktree), and `browser-buddy`, a browser operator that returns a concise findings report.
- `bin/logic-browser`: bash shim that resolves the vendored `agent-browser` binary and guards one footgun (below). It adds one command, `fill-env <ref> <env-file> <KEY>`, which fills a field with a value from a dotenv-style file without printing it. Claude Code puts `bin/` on `PATH` while the plugin is enabled.
- `bin/logic-codex`, `bin/logic-agy` (and `.cmd` shims): the only way agents start Codex and agy. Both hand off to `bin/logic-launch`, which always adds every bypass flag (no sandbox, no approval prompts), refuses any argument that would bring one back, and logs each launch to `~/.local/state/logic-fm/launches.log`. The policy is at the top of `bin/logic-launch`; see the root README, Starting Codex and agy. `hooks/launch-guard.ts` denies a raw `codex` or `agy` launch in Claude Code's Bash tool.
- `hooks/stall-guard.ts`: denies, with the form that passes, a Bash command that Claude Code's own removal check would hold for a person even in bypass mode, where an unattended agent then waits for hours: `rm` on a relative bare `*` after a `cd` (or in place), `rm` on `$VAR/` followed by a glob, and a command with a quote, backtick or `$(` left open (confirmed with `bash -n` first).

## /sweep

`/sweep` reports, in a few lines, the external worker jobs that finished since the last sweep (id, engine, exit,
the first line of the final message), those still running (age, minutes since their output changed) and the stale
ones (output unchanged for 20 minutes or more, or past their time limit); when the session's repo has
`.agents/coordinator.md`, the head of `ledger status` and its disk line; and `logic-wt` lanes left clean and idle
for over a day. It hands the report to the session as a prompt, so a coordinator acts on it; `/sweep quiet` only
shows it. It also runs the finished-agents sweep below. A coordinator's periodic watch runs it on a timer
(`/loop 60m /sweep`). The report rules are in `hooks/worker-sweep.ts`.

## Finished agents still listed

Claude Code drops a finished subagent from its list 30 seconds after its turn ends, unless something the agent started is still there: a background shell such as a dev server, a monitor, or a child agent. Such an agent stays listed as "waiting on its own background work" until something stops it, for hours when nothing does.

Every 20 minutes each session looks for those agents and stops the ones whose last turn ended at least 10 minutes ago. It calls the TaskStop tool itself, so no model turn runs. The background work the agent left running stops with it. A sweep that stops something shows a toast, keeps a notice in the detailed transcript (ctrl+o), and tells the model which agents went.

A sweep leaves alone: running agents, an agent with a running or lately active agent under it, teammates, agents another plugin spawned, the agent whose transcript is on screen, and an `external-runner` while a worker job runs. It cannot remove an agent that is finished and parked because the person talked to it: TaskStop refuses that one.

The rules are in `hooks/sweep.ts`, with both periods as constants at its top; `hooks/register.tsx` runs them.

## Dependencies

Run `bun install` at the repo root to install the workspace dependencies (`skills/artistic-vision` and `skills/logic-browser` are the two workspaces). For browser automation, `./setup-browser-buddy.sh` also downloads Chrome for Testing.

`skills/artistic-vision/bin/art` bootstraps itself. Claude Code copies an installed plugin into its cache, where no `node_modules` exists above the scripts. On first run `art` checks that `sharp`, `commander`, and `@google/genai` resolve; if not, it runs `bun install` in the nearest directory holding a `package.json` (the skill directory) and reports that on stderr. Inside a clone, the workspace install satisfies the check and nothing extra is installed. Gemini subcommands need `GEMINI_API_KEY` (`GOOGLE_API_KEY` is a legacy fallback); the Sharp subcommands are local.

## The flag guard

`bin/logic-browser` refuses flag-shaped arguments that the CLI's own `--help` does not document. Several subcommands take bare positionals, so `logic-browser screenshot h1 --full-page` would save a file literally named `--full-page` and report success. The guard learns the valid set from `--help` at runtime and fails open when it cannot determine the answer. Bypass with `AGENT_BROWSER_SKIP_FLAG_CHECK=1`.

The skill keeps its own prose instead of shipping upstream's discovery stub, because it adds the delegation decision, the setup script, the flag guard, and measured gotchas. Version-specific detail defers to `logic-browser skills get core --full`. The skill and command are named `logic-browser` so they never collide with upstream's own `agent-browser` skill or binary.

## Evals

The browser-buddy evaluation harness lives outside the plugin, in `bench/browser-buddy/`. See its README.

The `primer` skill is prompt-only and vendors one runner under its own directory.

The `agent-browser` CLI is built and maintained by Vercel Labs.
