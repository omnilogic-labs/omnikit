---
name: worktrees
description: >-
  Make, list, land and remove git worktrees with the logic-wt command: one
  worktree and branch per task or agent, landed by rebase and fast-forward.
  Use for "worktree", parallel branches, isolating an agent's work, "land a
  branch", or cleaning up leftover worktrees and branches.
license: MIT
---

# Worktrees

A git worktree is a second checkout of the same repo, on its own branch, in its own folder. Use one when work runs
in parallel: one worktree per task or per agent. Never put two workers in one worktree, and never build or commit
in the main checkout while worktrees are in use.

`logic-wt` does the whole lifecycle unless the repository configures its own `Worktree tool` in `.agents/coordinator.md` (use that wrapper when set). `logic-wt` is on PATH. Status goes to stderr and data to stdout, so its output is safe to parse. Run it from anywhere inside the repo, including from another worktree.

<!-- @if claude -->

Use `logic-wt`, not Claude Code's `isolation: "worktree"` or `EnterWorktree`: those put worktrees where the rest
of the workflow cannot find or land them.

<!-- @endif -->
<!-- @if codex,agy,copilot -->

Use `logic-wt`, not the host's own worktree mode: it puts worktrees where the rest of the workflow cannot find or
land them.

<!-- @endif -->

## Commands

- `logic-wt create <name> [base]`: makes the worktree `<root>/<name>` on a new branch `<prefix><name>`, from
  `base` (default: the base branch), runs the provision command there, and prints the worktree's path. It refuses
  if the folder or the branch already exists. Names use only `a-z`, `0-9`, `.`, `_` and `-`.
- `logic-wt list`: one line per worktree on a `<prefix>` branch, tab separated: name, branch, `clean` or `dirty`,
  commits ahead of the base branch, path.
- `logic-wt land <name> [--into <branch>]`: rebases `<prefix><name>` onto `<branch>` (default: the base branch)
  and fast-forwards `<branch>` to it, then prints the new commit. `<branch>` must be checked out somewhere (the
  main checkout, or another worktree) and clean. It refuses when both sides changed the same files since they
  split, and aborts a rebase that conflicts; either way nothing moves. If the branch's commits are already shared
  (on the base branch or a remote, or a merge commit is among them), it merges instead of rebasing, so no shared
  commit is rewritten. `merge` is an alias.
- `logic-wt remove <name>`: runs the teardown command, removes the worktree, and deletes the branch if the base
  branch already holds it. It refuses a worktree with uncommitted changes, and keeps a branch that is not merged.

With no arguments, or with `help`, it prints its usage.

## A worktree from start to finish

1. `path="$(logic-wt create fix-login)"`. Work only in `$path`; use absolute paths or `git -C "$path"`, since
   your shell may not stay in that folder.
2. Commit there on `<prefix>fix-login`. Stage explicit paths. Never `git stash`: every worktree shares the stash.
3. `logic-wt land fix-login` puts the work on the base branch as a straight line of commits.
4. `logic-wt remove fix-login` removes the folder and the now merged branch.

When `land` refuses over shared files or a conflict, run `git rebase <target branch>` inside the worktree, resolve
the conflicts, rerun the checks, commit, and land again.

To land several branches together, create one more worktree as the integration branch, land each branch into it
with `--into <prefix><name>`, run the checks there once, then land that branch into the base branch.

## Finish clean

When the work is done, only the base branch is left: run `logic-wt list` and `git branch`, land or remove every
worktree, and delete branches nobody needs. Never remove a worktree or branch you did not make without asking its
owner; a kept branch means its commits are not on the base branch yet.

## Settings

`logic-wt` reads `.agents/coordinator.md` at the root of the main checkout, if it exists. Each setting is one
`key: value` line (a list item and a bold key are fine; case does not matter):

| Setting       | Meaning                                                                    | Default                                     |
| ------------- | -------------------------------------------------------------------------- | ------------------------------------------- |
| Worktree root | Where worktrees go, relative to the main checkout or absolute.             | `../<repo>-worktrees`                       |
| Branch prefix | The prefix of each worktree's branch.                                      | `wave/`                                     |
| Base branch   | The branch `create` starts from and `land` and `remove` compare against.   | the branch checked out in the main checkout |
| Provision     | A shell command `create` runs in each new worktree (install dependencies). | none                                        |
| Teardown      | A shell command `remove` runs in a worktree before removing it.            | none                                        |

Provision output must be ignored by git (for example `node_modules/`), or the worktree counts as dirty and `remove`
refuses it. The same file holds the coordinator's other settings; `logic-wt` ignores the rest.

<!-- @if windows -->

## Windows

`logic-wt` is a bash script with no extension. Run it from Git Bash. From PowerShell, give bash its full path:
`& "$env:ProgramFiles\Git\bin\bash.exe" "$HOME\.local\bin\logic-wt" ...`. Never run it bare from PowerShell or
cmd: Windows opens an "Open with" dialog and the command never finishes.

<!-- @endif -->
