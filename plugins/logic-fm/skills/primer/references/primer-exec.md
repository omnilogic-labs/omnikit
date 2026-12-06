# primer-exec: the vendored task runner

Contents: Running it; Options; What it does per task; Output contract; Build / typecheck auto-detection; Invariants to keep.

`primer-exec` is a single TypeScript file shipped with this skill at
`bin/primer-exec.ts`. It is the standalone, sequential, dependency-ordered task
runner. Its name never clobbers a `run-tasks` script in a target repo.

Use `primer-exec` for a strictly sequential build, or when the Workflow tool is
not available. Use the dynamic Workflow (`references/build-workflow.md`) when you
want independent task groups to run in parallel.

## Running it

Run from the **target repo root** (cwd must be the project being built). It runs
under either `tsx` or `bun` and needs no install:

```bash
# from the project being built
npx tsx <skill-base-dir>/bin/primer-exec.ts --list
bun <skill-base-dir>/bin/primer-exec.ts            # equivalent

# optional: put it on PATH for convenience
ln -sf <skill-base-dir>/bin/primer-exec.ts ~/.local/bin/primer-exec
primer-exec --list
```

`<skill-base-dir>` is the directory the Skill loader prints when the skill loads
(the `primer` skill folder).

## Options

```
--task-dir <dir>     task directory (default: docs/init)
--from <NN>          start at task number NN (inclusive)
--only <NN>          run only task NN (implies --force for that task)
--list               list tasks with completion and dependency state, then exit
--dry-run            show what would run without spawning anything
--force              re-run tasks even if their marker exists
--resume             checkpoint a dirty tree and surface recent commits to the agent
--idle-timeout <s>   idle watchdog seconds, 0 disables (default: 600)
--model <name>       claude model (default: opus)
--effort <level>     claude effort (default: max)
--api-billing        use ANTHROPIC_API_KEY billing instead of the subscription default
```

## What it does per task

1. Spawn `claude -p` with the task body plus a generic preamble (read CLAUDE.md
   and docs/init.md, do the task, commit your own work, do not mint the marker,
   use context7 for versions, no foreground servers). Prompt is piped on stdin.
2. Stream the JSON output to `logs/run-tasks/<slug>.jsonl`, watching an idle
   timer and a post-result teardown timer.
3. After the child exits cleanly, run four gates in order, fail-fast: clean tree,
   build (auto-detected), the task's acceptance command, typecheck (auto-detected).
4. Require at least one changed file (unless the task sets `allow-empty: true`),
   then mint an empty `[task-complete] NN-slug` marker commit.

Idempotency is durable: re-running skips any task whose marker exists on HEAD.
`--force` or `--only` re-runs anyway. Missing dependencies always block, even
under `--force`.

## Output contract

- Human-readable progress goes to **stderr**.
- Machine-readable state events go to **stdout**, one JSON object per line:
  `task_start`, `task_done`, `task_fail`, `gate_fail`, `task_blocked`,
  `task_dryrun`, `task_interrupted`, `run_done`. A wrapping workflow or CI job
  can parse stdout without the human chatter interfering.
- Full child JSONL and stderr are teed to `logs/run-tasks/`.

## Build / typecheck auto-detection

Package manager is detected by lockfile (`bun.lock*` then `pnpm-lock.yaml` then
`yarn.lock` then npm). Build runs `<pm> run build` if `package.json` has a
`build` script, else it is skipped with a note. Typecheck runs `tsc --noEmit`
(through the detected pm) if `tsconfig.json` exists, else it is skipped. The
acceptance command always runs whatever the task declares, verbatim.

## Invariants to keep

Keep these when editing the runner:

- **Idle watchdog.** One idle timer, disabled on the first result event of any
  subtype; after a result, an explicit SIGTERM then SIGKILL; every guard uses an
  `exited` flag, never `child.killed`.
- **One log stream.** Output goes through `readline` on a single write stream,
  which flushes the final partial line.
- **Ctrl-C stops the run.** `interrupted` dominates at exit (exit 130); a second
  Ctrl-C force-kills.
- **Acceptance always runs.** It comes from frontmatter and runs verbatim, for
  any tool.
- **No empty completions.** A task with zero file changes fails unless it sets
  `allow-empty: true`.
- **The subagent commits its own work.** The runner only mints an empty marker
  and fails a dirty tree.
- **Numeric order.** Tasks sort numerically (`\d{2,}`), and `--from 6` matches
  `06-...`.
- **Argument arrays.** Every git call uses an argument array, never a shell
  string, and git output is matched in process, never through `grep -q`.
- **Dependencies.** Tasks are sorted topologically by `deps`; a task whose deps
  are not complete is blocked.
