# Omnikit

Cross-platform agent skills by Omnilogic Labs, for Claude Code, Codex, and Antigravity (agy).

## Layout

- `src/skills/` and `src/agents/` are the source. Edit there, never the generated output: `plugins/logic-fm/{skills,agents}`, root `skills/`, and `dist/`
- `scripts/build/` is the compiler; `hosts.ts` is the one table of per-host models and tools, `os.ts` the OS table, `kits.ts` the kit table
- `bun run build` regenerates every tree; run it after any `src/` or `scripts/build/` change. Committed trees are always any-OS; `dist/` follows `OMNIKIT_OS`, else the OS in `dist/*/.os`, else the detected OS, and `--os` overrides. `bun run build:check` and `bun run verify` fail on stale output
- `plugins/logic-fm/` is the whole plugin: generated `skills/` and `agents/`, plus `bin/` (including `bin/omsg`, `bin/logic-wt` and `bin/logic-browser`, which install.sh links into `~/.local/bin`), `omsg/`, `evals/`
- `plugins/logic-fm-essentials/` is the essentials kit for people who are not developers: `plain-writing`, `artistic-vision`, `logic-browser` and `browser-buddy`, no hooks. Its `skills/`, `agents/` and `bin/` are generated; `<!-- @if kit:essentials -->` and `<!-- @if kit:full -->` tell the trees apart. `install.sh --kit essentials` installs it instead of the whole plugin; one kit at a time
- `skills/` is the committed portable copy for `npx skills` (a dispatcher plus `platforms/<host>.md`); `dist/` is gitignored, built per machine
- `.claude-plugin/marketplace.json` is the marketplace manifest; it lists both plugins
- `install.sh` is the single install path; `scripts/skill-stats.sh` checks budgets
- `install.sh` refreshes Claude Code's cached copy of the plugin on every run when it differs from the clone, and `--check` flags a differing one as `stale-cache`, so a change lands without a version bump

## Skills

- apollo: Apollo.io people and company search and enrichment, credit-aware
- logic-browser: drive Vercel's agent-browser CLI through the `logic-browser` wrapper (`bin/logic-browser`)
- artistic-vision: Gemini image generation and editing, Sharp processing
- bughunt: dispatch bughunter agents, each in its own worktree, and collect what they found and fixed
- coordinator: run multi-step work through planner, delegate, and reviewer agents
- omsg: message the owner and other agent sessions with the omsg command
- onepassword: read secrets through the op CLI
- plain-writing: write prose a reader understands on the first pass
- primer: turn a product idea into a build brief and task files
- questionnaire: turn a JSON list of decisions into an artifact page the owner answers and pastes back
- render: Render.com blueprints, SSH, and REST API
- worktrees: one git worktree per task or agent with the logic-wt command: create, list, land, remove

## Agents

- planner (opus), delegate (sonnet; opus for complex work), reviewer (opus; another model family when available)
- browser-buddy (haiku, medium effort): browser operator
- bughunter (sonnet): finds one bug in the browser, has a deep-tier agent describe a fix, fixes, retests and commits in its own worktree
- external-runner (haiku, low effort): runs one Codex or agy job via the external_worker tool, relays its progress, and returns the final message; the main thread may not call the tool itself

## Conventions

- Never use em dashes or en dashes.
- SKILL.md bodies at most 150 lines, descriptions at most 300 chars; enforced by `bun run budget` or `scripts/skill-stats.sh --strict`.
- Scripts use #!/bin/bash with set -e; status to stderr, output to stdout.
- Windows: where a SKILL.md tells the agent to run a bash helper, say to run it from Git Bash, or from PowerShell via `& "$env:ProgramFiles\Git\bin\bash.exe"`, never bare (an extensionless file opens an "Open with" dialog and hangs the agent). See README, Windows.
- A script that finds files relative to itself resolves its path with `realpath "$0"` first: Codex and agy reach it through a symlink, and Git Bash's `cd -P` resolves only the last component.
- Paths handed to `$.fs` in hooks are resolved by the engine, so `/tmp/x` is `<current drive>:\tmp\x` on Windows while bash sees `%TEMP%\x`. Share one path between them by having bash print it (`pwd -W` in Git Bash).
- Hooks start bash through `bashExe($)` in `hooks/register.tsx`, never a bare `bash`: from a native Windows process that name is usually the WSL launcher, which drops the script's arguments and cannot read Windows paths.
- Version bumps update marketplace.json (its own version and each plugin entry) and every plugin.json.
- Use `bun`, never npm or pnpm. After adding or renaming a skill, run `bun run build` and `bash install.sh`.
- Name no model outside `hosts.ts`; templates use `{{tier.deep}}` and similar.
- After changing skills, agents, or install.sh, run `bun run verify` (`bun run verify:ask` also asks each tool's model).
- Coordinate multi-step work with the coordinator skill; finished work lands on main with no leftover branches or worktrees.
- What the owner says about a task stays with that task. Only what the owner states as always true becomes a rule here or in a skill; its exact words go in `docs/owner-notes.md` and the rule points to them. The coordinator skill's `references/owner-notes.md` says how to tell the two apart (owner note: docs/owner-notes.md#2026-12-01-scope-what-the-owner-says).
