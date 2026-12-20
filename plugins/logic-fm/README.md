# logic.fm plugin

One hookless plugin carrying every logic.fm skill, agent, and CLI utility (`logic-wt`, `logic-browser`, `logic-delegate`, `logic-board`).

`skills/`, `agents/`, and `generated/` here are generated from `src/` and `scripts/build/hosts.ts` by `bun run build`. Do not edit them; edit `src/` and rebuild.

## Skills

- `apollo`: Apollo.io people and company search and enrichment, credit-aware.
- `artistic-vision`: Gemini-powered image intelligence plus Sharp-powered local image processing.
- `bughunt`: dispatch `bughunter` agents that each find, fix, and retest a bug in their own worktree.
- `coordinator`: lightweight coordinator workflow using vertical slices, 4-field briefs, tiered testing, two-step visual review, and `logic-delegate`.
- `logic-browser`: drive Vercel Labs' `agent-browser` CLI through `bin/logic-browser` (flag guard, `fill-env`, sessions).
- `onepassword`: reliable secret retrieval from 1Password through the `op` CLI.
- `plain-writing`: write prose a reader understands on the first pass.
- `primer`: turn a vague product idea into a build brief, task files, and a build run.
- `questionnaire`: build a decision questionnaire page from JSON, with a paste-back answer block.
- `render`: Render.com blueprints, SSH, hosting model, and REST API.
- `worktrees`: manage parallel git worktrees with `logic-wt` (or a repository's configured worktree tool).

## Agents and binaries

- `agents/`: `planner`, `implementer`, `reviewer`, `bughunter`, and `browser-buddy`.
- `bin/logic-delegate` (and `lib/delegate.ts`, plus `bin/logic-delegate.cmd` on Windows): repo-agnostic cross-agent runner supporting `--engine claude|codex|agy`, `--mode plan-execute|direct|plan-only`, `.agents/coordinator.md` model overrides, and `--ssh <user@host>` remote execution.
- `bin/logic-browser`: bash shim wrapping `agent-browser` with flag validation and `fill-env`.
- `bin/logic-wt`: bash worktree lifecycle helper reading `.agents/coordinator.md` when present.
- `bin/logic-board` (and `lib/board.ts`, plus `bin/logic-board.cmd` on Windows): compact GitHub Issues and Project v2 board CLI reading `.agents/coordinator.md` automatically.

## Dependencies

Run `bun install` at the repo root to install workspace dependencies (`skills/artistic-vision` and `skills/logic-browser`). For browser automation, `./setup-browser-buddy.sh` downloads Chrome for Testing. `skills/artistic-vision/bin/art` also bootstraps its own dependencies on first run inside a plugin cache copy.

## Evals

Browser evaluation harnesses live in `bench/browser-buddy/`. Prompt/criteria evals for skills live in `evals/`. `primer` is prompt-only and vendors one TypeScript runner under its own skill directory.
