# Worktree helper

`scripts/wt` (in this SKILL.md's directory, not the repo root `scripts/`) creates, lists, lands, and removes one worktree per task. Status goes to stderr and data to
stdout, so `scripts/wt list` is safe to parse. It is bash: on Windows run it from Git Bash, or from PowerShell as `& "$env:ProgramFiles\Git\bin\bash.exe" <skill dir>/scripts/wt ...`, never bare.

- `create <name> [base]` makes `<root>/<name>` on branch `<prefix><name>` and prints its path.
- `list` prints name, branch, clean or dirty, commits ahead, and path.
- `land <name> [--into <branch>]` rebases the task branch onto `<branch>` and fast-forwards `<branch>`. It refuses
  when both sides changed the same files since their merge-base, and aborts a conflicting rebase. It merges instead
  only when the task's commits are already on the base branch or a remote, or include a merge, since rebasing
  would rewrite shared commits. `merge` is an alias.
- `remove <name>` refuses a dirty worktree and keeps an unmerged branch.

The defaults are `../<repo>-worktrees/<name>` on `wave/<name>`; `.agents/coordinator.md` can change both.

`scripts/ledger`, beside it, is your only way to write the ledger; run it the same way. `references/ledger.md` lists its commands.

