# Omnikit

Cross-platform agent skills by Omnilogic Labs, for Claude Code, Codex, Antigravity (agy), and GitHub Copilot CLI (copilot).

## Layout

- `src/skills/` and `src/agents/` are the source. Edit there, never the generated output: `plugins/logic-fm/{skills,agents,generated}`, `plugins/logic-fm-essentials/{skills,agents,bin}`, root `skills/`, and `dist/`.
- `scripts/build/` is the compiler; `hosts.ts` is the one table of per-host models and tools, `os.ts` the OS table, `kits.ts` the kit table.
- `bun run build` regenerates every tree; run it after any `src/` or `scripts/build/` change. Committed trees are always any-OS; `dist/` follows `OMNIKIT_OS`, else the OS in `dist/*/.os`, else the detected OS, and `--os` overrides. `bun run build:check` and `bun run verify` fail on stale output.
- `plugins/logic-fm/` is the hookless whole plugin: generated `skills/`, `agents/`, and `generated/defaults.json`, plus `bin/` (`logic-wt`, `logic-browser`, `logic-delegate`, `logic-board`, linked into `~/.local/bin`), `lib/`, and `evals/`.
- `plugins/logic-fm-essentials/` is the smaller essentials kit (`plain-writing`, `artistic-vision`, `logic-browser`, and `browser-buddy`). `install.sh --kit essentials` installs it instead of the full plugin.
- `skills/` is the committed portable copy for `npx skills` (a dispatcher plus `platforms/<host>.md`); `dist/` is gitignored, built per machine.
- `.claude-plugin/marketplace.json` is the marketplace manifest listing both plugins.
- `install.sh` is the single install path (refreshes stale Claude plugin caches automatically); `scripts/skill-stats.sh` checks token and size budgets.

## Skills

- `apollo`: Apollo.io people and company search and enrichment, credit-aware
- `artistic-vision`: Gemini image generation and editing, Sharp local processing
- `bughunt`: dispatch `bughunter` agents in isolated worktrees to find, fix, and retest web bugs
- `coordinator`: lightweight coordinator workflow using vertical slices, 4-field briefs, GitHub Issues/Project board tracking, tiered testing, and `logic-delegate` or native subagents
- `logic-browser`: drive Vercel's `agent-browser` CLI through `bin/logic-browser`
- `onepassword`: read secrets through the `op` CLI
- `plain-writing`: write prose a reader understands on the first pass
- `primer`: turn a product idea into a build brief and task files
- `questionnaire`: turn a JSON list of decisions into a browser page with an answer block
- `render`: Render.com blueprints, SSH, and REST API
- `worktrees`: manage parallel git worktrees with `logic-wt` (or a repo's configured wrapper)

## Agents

- `planner` (deep tier): slices work vertically, sets disjoint file ownership and clear checks/judged goals, never edits product code
- `implementer` (fast tier): executes an approved plan or task end to end in its assigned worktree and returns concise verification proof
- `reviewer` (deep tier, preferably another model family): independent wave/milestone gate with two-step blind visual checks, never edits product code
- `browser-buddy` (`haiku`, medium effort): headless browser operator
- `bughunter` (fast tier): reproduces one browser bug, gets a fix plan from a deep model, fixes, retests, and commits in its worktree

## Conventions

- Never use em dashes or en dashes.
- `SKILL.md` bodies at most 150 lines, descriptions at most 300 chars; enforced by `bun run budget` or `scripts/skill-stats.sh --strict`.
- Bash scripts use `#!/bin/bash` with `set -e` (status to stderr, output to stdout) and resolve `realpath "$0"` first. Windows PowerShell/cmd users run bash helpers via Git Bash (`& "$env:ProgramFiles\Git\bin\bash.exe" ...`) or `.cmd` shims (`logic-delegate.cmd`).
- Version bumps update `marketplace.json` and every `plugin.json`.
- Use `bun`, never npm or pnpm. After changing `src/` or `scripts/build/`, run `bun run build` and `bun run verify` (or `scripts/verify-worktree.ts` from a branch).
- Name no model outside `hosts.ts`; Markdown templates use `{{tier.deep}}` and similar; `lib/delegate.ts` reads `generated/defaults.json`.
- Only what the owner states as standing becomes a rule here or in a skill, with its exact quote kept in `docs/owner-notes.md`. (`omsg` was retired pending redesign; see `docs/redesign-messaging.md`.)
