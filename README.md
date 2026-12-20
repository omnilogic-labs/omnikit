# Omnikit

A hookless Claude Code plugin marketplace that also installs its skills, agents, and `logic-delegate` CLI for Codex, Antigravity (`agy`), and GitHub Copilot CLI (`copilot`). By [Omnilogic Labs](https://github.com/omnilogic-labs).

## Skills

One plugin, `logic-fm` (shown as `logic.fm`), carries every skill and agent (`logic-fm:<name>` in Claude Code):

- `apollo`: Apollo.io people and company search and enrichment, with explicit credit awareness
- `artistic-vision`: Gemini image generation and editing, Sharp local processing
- `bughunt`: dispatch `bughunter` agents that find, fix, and retest bugs in their own worktrees
- `coordinator`: lightweight parallel build coordination using vertical slices, 4-field briefs, GitHub Issues/Project board tracking, tiered testing, two-step visual review, and `logic-delegate` (see [the repo migration guide](src/skills/coordinator/references/migration.md) when updating older repos)
- `logic-browser`: drive Vercel's [agent-browser](https://github.com/vercel-labs/agent-browser) CLI through the `logic-browser` guard wrapper
- `onepassword`: read secrets through the `op` CLI
- `plain-writing`: write prose a reader understands on the first pass
- `primer`: turn a product idea into a build brief and task files
- `questionnaire`: turn a JSON list of decisions into a self-contained browser page
- `render`: Render.com blueprints, SSH, and REST API
- `worktrees`: manage parallel git worktrees with `logic-wt` (or a repo's configured worktree wrapper)

Agents: `planner`, `implementer`, `reviewer`, `browser-buddy`, and `bughunter`.

> Note: `omsg` and runtime tool-call hooks were removed while cross-platform agent messaging is redesigned (`docs/redesign-messaging.md`).

### Kits

A kit is a smaller plugin built from the same sources:

- `essentials` (plugin `logic-fm-essentials`): holds `plain-writing`, `artistic-vision`, `logic-browser`, and the `browser-buddy` agent, with no coordinator or CLI wrappers other than `logic-browser`.

## Install

Clone, preview, then install. The installer is safe to re-run, installs zero runtime hooks, and removes any stale `omsg` hooks left from older versions.

```bash
git clone https://github.com/omnilogic-labs/omnikit.git
cd omnikit
bash install.sh --dry-run
bash install.sh
```

| Tool               | How it installs                                                                                     |
| ------------------ | --------------------------------------------------------------------------------------------------- |
| Claude Code        | `logic-fm@omnikit` plugin from this clone's `omnikit` marketplace                                   |
| Codex CLI          | skill links in `~/.agents/skills`, agent links in `~/.codex/agents`, into `dist/codex`              |
| Antigravity CLI    | skill links in `~/.gemini/config/skills`, agent links in `~/.gemini/config/agents`, into `dist/agy` |
| GitHub Copilot CLI | skill links in `~/.copilot/skills`, agent links in `~/.copilot/agents`, into `dist/copilot`         |

Commands linked into `~/.local/bin`: `logic-wt`, `logic-browser`, `logic-delegate`, and `logic-board` (plus `logic-delegate.cmd` and `logic-board.cmd` on Windows).

Flags: `--claude`, `--agents`/`--codex`, `--agy`, `--copilot`, `--kit essentials`, `--browser` (install Chrome for `logic-browser`), `--force`, `--check`, `--dry-run`. Run `install.sh` from the main checkout, never a worktree. On Windows, run from **Git Bash** with Developer Mode enabled (for real symlinks) and `bun` + `jq` on `PATH`.

## Cross-agent delegation (`logic-delegate`)

`logic-delegate` is a repo-agnostic CLI for running headless tasks or heavy-plan -> light-execute loops across Claude, Codex, Antigravity, and GitHub Copilot CLI inside any worktree (or remotely over `--ssh`), saving brief/plan/logs inside `.git/logic-delegate/` so working trees stay clean:

```bash
# Plan read-only on deep tier, then execute on fast tier inside a worktree
logic-delegate --engine claude --worktree /path/to/lane --brief-file brief.md
logic-delegate --engine codex --worktree /path/to/lane --brief-file brief.md
logic-delegate --engine copilot --worktree /path/to/lane --brief-file brief.md

# Single-loop direct execution (for visual checks or Antigravity sessions)
logic-delegate --engine agy --mode direct --worktree /path/to/lane --brief-file brief.md

# Read-only cross-engine review
logic-delegate --engine copilot --read-only --worktree /path/to/lane --brief-file review.md

# Stream a local brief over batch-mode SSH to run on another workstation
logic-delegate --ssh user@host --engine codex --worktree /remote/lane --brief-file brief.md
```

`--read-only` runs direct mode without write permissions across all engines (avoiding Copilot's `--mode plan` plan-authoring stop during reviews).

Repositories can override default planner/executor models per engine in `.agents/coordinator.md`, or flags (`--planner-model`, `--planner-effort`, `--executor-model`, `--executor-effort`) can override them per call.

## Verify

```bash
bun run verify       # check installation and loaded plugin/links (disposable profile in worktrees)
bun run verify:ask   # also send one prompt to claude, codex, agy, and copilot
```

## Development

```bash
bun install
bun run build         # regenerate plugins/, skills/, and dist/ from src/ and hosts.ts
bun run build:check   # fail if committed generated outputs differ from src/
bun run budget        # enforce token, line-count, dash, and portable-syntax limits
bun test              # run build, delegation, installer, and tool tests
bun run check         # prettier check + strict claude plugin validation
```

Source lives in `src/`, compiler tables in `scripts/build/hosts.ts`, `os.ts`, and `kits.ts`, and the delegation runner in `plugins/logic-fm/lib/delegate.ts`. Never hand-edit generated trees (`plugins/logic-fm/{skills,agents,generated}`, `plugins/logic-fm-essentials/{skills,agents,bin}`, root `skills/`, or `dist/`).

## License

[MIT](LICENSE) - Omnilogic Labs
